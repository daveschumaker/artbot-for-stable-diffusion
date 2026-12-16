import { JobStatus } from '_types'
import AppSettings from 'app/_data-models/AppSettings'
import { uuidv4 } from 'app/_utils/appUtils'
import {
  batchAcknowledgements,
  forgetAcknowledgement,
  rememberAcknowledgement,
  type BatchClaim
} from 'app/_utils/batchAcknowledgements'
import { batchFields, type PendingBatch } from 'app/_utils/batchState'
import {
  activeBatchSubmissions,
  submissionLockName
} from 'app/_utils/batchSubmissionOwner'
import {
  completedCard,
  getImageDetails,
  putCompletedImage
} from './completedImages'
import { db } from './dexie'
import { queueImageCount } from './imageCounts'
import { matchesPendingRequest } from './pendingJobs'

// Single requests also use the claim and recovery path. Only jobs with
// batchSize use the batch-specific polling and result transactions.
export const claimPendingJobForSubmission = async (id: number, jobId: string) =>
  db.transaction('rw', db.pending, async () => {
    const current = await db.pending.get(id)
    if (
      !current ||
      current.jobId !== jobId ||
      current.jobStatus !== JobStatus.Waiting
    ) {
      return null
    }
    // Check inside the write transaction so concurrent tabs cannot claim
    // the same slot. A POST awaiting its response already occupies a slot.
    const occupied = await db.pending
      .where('jobStatus')
      .anyOf(JobStatus.Requested, JobStatus.Queued, JobStatus.Processing)
      .count()
    if (occupied >= AppSettings.get('maxConcurrency')) return null
    const claimed = {
      ...current,
      jobStatus: JobStatus.Requested,
      // When this tab took it. See recoverBatchSubmissions.
      requestedAt: Date.now()
    }
    delete claimed.singleDownloadRetry
    await db.pending.put(claimed)
    return claimed
  })

const acknowledgedRow = (row: PendingBatch, jobId: string) => ({
  ...row,
  // As with a detached claim, a cancelled single needs durable DELETE
  // handling when its POST finally returns an ID.
  ...(row.batchSize || row.batchCancelRequested
    ? { batchSubmissionId: row.jobId, batchSize: row.batchSize ?? 1 }
    : {}),
  jobId,
  timestamp: Date.now(),
  batchKudosTotal: undefined,
  batchStatusFetchedAt: undefined,
  jobStatus: JobStatus.Queued
})

// Called inside a pending-table write transaction. Never replace a newer claim.
// An accepted request whose claim was removed or superseded gets its own row:
// cancel that request and collect its already-finished images via normal polling.
const attachAcceptedRequest = async (claim: BatchClaim, jobId: string) => {
  const existing = await db.pending.where('jobId').equals(jobId).first()
  if (existing) return existing
  const row = await db.pending.get(claim.id)
  if (row?.jobId === claim.jobId && row.requestedAt === claim.requestedAt) {
    const acknowledged = acknowledgedRow(row, jobId)
    await db.pending.put(acknowledged)
    return acknowledged
  }
  const recovered = {
    models: [],
    prompt: '',
    ...claim,
    jobId,
    timestamp: Date.now(),
    // Detached single-image requests also need durable cancellation.
    batchSize: claim.batchSize ?? 1,
    batchCancelRequested: true,
    jobStatus: JobStatus.Queued
  }
  const detached: Record<string, any> = { ...recovered }
  delete detached.id
  const id = await db.pending.add(detached)
  return { ...detached, id }
}

export const acknowledgeSubmission = async (
  library: string,
  claim: BatchClaim,
  jobId: string
) => {
  const key = rememberAcknowledgement(library, claim, jobId)
  if (library !== db.name) return
  const row = await db.transaction('rw', db.pending, () =>
    attachAcceptedRequest(claim, jobId)
  )
  forgetAcknowledgement(key)
  return row
}

// A claim older than this belongs to a tab that was reloaded or closed while
// sending the request. Live requests finish well within it.
const STALE_CLAIM_MS = 2 * 60 * 1000

/**
 * Recover accepted requests before expiring abandoned submission claims.
 * Only a claim with no known Horde ID can be offered for manual retry.
 */
export const recoverBatchSubmissions = async (
  isSubmitting: (id: number) => boolean = () => false
) => {
  const cutoff = Date.now() - STALE_CLAIM_MS
  const owners = await activeBatchSubmissions()
  const committed: { key: string; row: PendingBatch }[] = []
  const expired = await db.transaction('rw', db.pending, async () => {
    for (const { key, claim, hordeId } of batchAcknowledgements(db.name)) {
      const row = await attachAcceptedRequest(claim, hordeId)
      committed.push({ key, row })
    }
    const claims = await db.pending
      .where('jobStatus')
      .equals(JobStatus.Requested)
      .toArray()
    let changed = 0
    for (const job of claims) {
      if (
        (job.requestedAt ?? 0) < cutoff &&
        !isSubmitting(job.id) &&
        !owners.has(submissionLockName(db.name, job))
      ) {
        await db.pending.update(job.id, {
          jobStatus: JobStatus.Error,
          errorMessage:
            "ArtBot couldn't confirm this request reached the AI Horde. If the image doesn't appear in your library, retry it."
        })
        changed++
      }
    }
    return changed
  })
  // Keep the receipts available for retry if the transaction rolls back.
  for (const { key } of committed) forgetAcknowledgement(key)
  return { expired, recovered: committed.map(({ row }) => row) }
}

export interface SubmissionFailure {
  message: string
  failSiblings: boolean
  acceptanceUnknown?: boolean
}

/** Only the submitting claim may reject itself or its waiting siblings. */
export const rejectPendingSubmission = async (
  library: string,
  claim: BatchClaim,
  failure?: SubmissionFailure
) => {
  if (db.name !== library) return []
  return db.transaction('rw', db.pending, async () => {
    const row = await db.pending.get(claim.id)
    if (
      row?.jobId !== claim.jobId ||
      row.requestedAt !== claim.requestedAt ||
      row.jobStatus !== JobStatus.Requested
    )
      return []
    const affected = [claim.id]
    if (row.batchCancelRequested && !failure?.acceptanceUnknown)
      await db.pending.delete(row.id)
    else if (!failure)
      await db.pending.update(row.id, { jobStatus: JobStatus.Waiting })
    else
      await db.pending.update(row.id, {
        jobStatus: JobStatus.Error,
        errorMessage: failure.message
      })
    if (failure?.failSiblings && row.parentJobId && !row.batchCancelRequested) {
      await db.pending
        .where('jobStatus')
        .equals(JobStatus.Waiting)
        .filter(
          (job: { parentJobId?: string }) => job.parentJobId === row.parentJobId
        )
        .modify(
          (job: {
            id: number
            jobStatus: JobStatus
            errorMessage?: string
          }) => {
            affected.push(job.id)
            job.jobStatus = JobStatus.Error
            job.errorMessage = failure.message
          }
        )
    }
    return affected
  })
}

// Waiting cancellation and POST acknowledgement must observe the same stored row
// as the tab which claimed it, even when another tab still shows a temporary ID.
export const prepareBatchCancellation = (
  snapshot: PendingBatch,
  queuedOnly: boolean
) =>
  db.transaction('rw', db.pending, async () => {
    const { id } = snapshot
    const row = await db.pending.get(id)
    if (!row || !matchesPendingRequest(snapshot, row)) return
    if (
      queuedOnly &&
      (row.jobId !== snapshot.jobId || row.jobStatus !== JobStatus.Queued)
    )
      return
    if (
      row.jobStatus === JobStatus.Waiting ||
      row.jobStatus === JobStatus.Error
    ) {
      await db.pending.delete(id)
      return
    }
    if (row.jobStatus === JobStatus.Requested) {
      await db.pending.update(id, { batchCancelRequested: true })
      return { ...row, batchCancelRequested: true }
    }
    return row
  })

export const retryFailedJob = (id: number, jobId: string) =>
  db.transaction('rw', db.pending, async () => {
    const row = await db.pending.get(id)
    if (
      row?.jobId === jobId &&
      row.jobStatus === JobStatus.Error &&
      !row.batchCancelStatus
    ) {
      await db.pending.update(id, {
        jobId: uuidv4(),
        requestedAt: undefined,
        batchSubmissionId: undefined,
        jobStatus: JobStatus.Waiting,
        errorMessage: undefined,
        batchKudosTotal: undefined,
        batchCancelRequested: false
      })
    }
  })

type BatchOwner = Pick<BatchClaim, 'id' | 'jobId'>

// Read inside the caller's write transaction. A retry can reuse the table
// id, so an old poll or download must also match the current Horde id.
async function activeBatch(owner: BatchOwner) {
  const row: PendingBatch | undefined = await db.pending.get(owner.id)
  if (
    row &&
    row.jobId === owner.jobId &&
    (row.jobStatus === JobStatus.Queued ||
      row.jobStatus === JobStatus.Processing)
  )
    return row
}

export const reserveBatchStatusFetch = (
  id: number,
  jobId: string,
  interval: number
) =>
  db.transaction('rw', db.pending, async () => {
    const row = await activeBatch({ id, jobId })
    const now = Date.now()
    if (
      !row ||
      row.batchCancelRequested ||
      row.batchCancelStatus ||
      now - (row.batchStatusFetchedAt ?? 0) < interval
    )
      return
    await db.pending.update(id, { batchStatusFetchedAt: now })
    return now
  })

/** Commit the full gallery image and its lightweight Pending card together. */
export const saveBatchImageAndCard = (
  owner: BatchOwner,
  image: Record<string, any>
) =>
  db.transaction('rw', db.completed, db.pending, db.settings, async () => {
    const request = await activeBatch(owner)
    if (!request) throw new Error('Batch is no longer active')
    const existing = await db.completed
      .where('jobId')
      .equals(image.jobId)
      .first()
    if (!existing) {
      await putCompletedImage(image)
      await queueImageCount(image.jobId)
    }
    const saved = existing ?? image
    const ids: string[] = request.batchSavedIds ?? []
    if (!ids.includes(image.jobId)) {
      await db.pending.update(owner.id, {
        batchSavedIds: [...ids, image.jobId],
        batchKudosAssigned:
          (Number(request.batchKudosAssigned) || 0) + (Number(saved.kudos) || 0)
      })
    }
    const card = await db.pending.where('jobId').equals(image.jobId).first()
    if (card) return card
    const details = completedCard(saved)
    const id = await db.pending.add(details)
    return { ...details, id }
  })

// Finalize exactly once. If an image could not be collected, keep its cost
// with a surviving generation as well as the independent total on the error.
export const settleBatch = (
  job: BatchOwner,
  failure?: { batchSize: number; errorMessage: string }
) =>
  db.transaction('rw', db.pending, db.completed, async () => {
    const row = await activeBatch(job)
    if (!row) return
    const assigned = row.batchKudosAssigned || 0
    const total = Math.max(assigned, row.batchKudosTotal || 0)
    if (total > assigned) {
      for (const id of row.batchSavedIds ?? []) {
        const image = await db.completed.where('jobId').equals(id).first()
        if (!image || image.hordeRequestId !== job.jobId) continue
        await db.completed.update(image.id, {
          kudos: (Number(image.kudos) || 0) + (total - assigned),
          hordeRequestKudos: total
        })
        getImageDetails.delete(id)
        break
      }
    }
    if (!failure) return db.pending.delete(job.id)
    await db.pending.update(job.id, {
      ...Object.fromEntries(batchFields.map((field) => [field, undefined])),
      ...failure,
      batchKudosTotal: total,
      jobStatus: JobStatus.Error
    })
  })
