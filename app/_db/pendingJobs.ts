import { type CreateImageJob, JobStatus } from '_types'
import type CreateImageRequest from 'app/_data-models/CreateImageRequest'
import { setUnsupportedBrowser } from 'app/_store/appStore'
import { isBatchRequest } from 'app/_utils/batchRequests'
import type { HordeStatus, PendingBatch } from 'app/_utils/batchState'
import { db } from './dexie'

export interface PendingJob {
  batchCancelStatus?: HordeStatus
  parentJobId?: string
  id: number
  timestamp?: number
  deferred?: true
  jobId?: string | undefined
  errorMessage?: string
  jobStatus: JobStatus
  favorited?: boolean
}

export const allPendingJobs = async (status?: string) => {
  try {
    if (status) {
      return await db?.pending?.where('jobStatus')?.equals(status)?.sortBy('id')
    } else {
      return await db?.pending?.orderBy('id')?.toArray()
    }
  } catch (err: any) {
    if (
      err.message.indexOf(
        'A mutation operation was attempted on a database that did not allow mutations'
      ) >= 0
    ) {
      setUnsupportedBrowser(true)
    }
    return []
  }
}

export const pendingCount = async () => {
  return await db.pending.count()
}

export const getPendingJobDetails = async (jobId: string) => {
  return await db.pending.where('jobId').equals(jobId).first()
}

/** One pending row by table id. Unlike allPendingJobs, errors aren't hidden. */
export const getPendingJobById = (id: number) => db.pending.get(id)

// Acknowledgement replaces the temporary ID, while a manual retry starts a
// distinct submission on the same row. An old Error card can only remove
// the error it displayed.
export function matchesPendingRequest(
  snapshot: PendingBatch,
  row: PendingBatch
) {
  if (snapshot.id !== row.id) return false
  if (
    snapshot.jobStatus === JobStatus.Error ||
    row.jobStatus === JobStatus.Error
  )
    return snapshot.jobStatus === row.jobStatus && snapshot.jobId === row.jobId
  if (snapshot.jobId === row.jobId) return true
  return (
    (snapshot.jobStatus === JobStatus.Waiting ||
      snapshot.jobStatus === JobStatus.Requested) &&
    row.batchSubmissionId === snapshot.jobId &&
    (row.jobStatus === JobStatus.Queued ||
      row.jobStatus === JobStatus.Processing)
  )
}

export async function addPendingJobToDexie(job: CreateImageRequest) {
  if (await getPendingJobDetails(job.jobId)) return db.pending.put({ ...job })
  // A reroll can carry the original image's id. Let Dexie assign a new one.
  const row: Partial<CreateImageRequest> = { ...job }
  delete row.id
  return db.pending.add(row)
}

export function updatePendingJobInDexie(id: number, changes: object) {
  return db.pending.update(id, changes)
}

// A poll or another tab may have advanced the job during its first check.
export function recordInitialQueuePosition(
  id: number,
  jobId: string,
  wait: number,
  position?: number
) {
  return db.pending
    .where(':id')
    .equals(id)
    .filter(
      (row: PendingJob) =>
        row.jobId === jobId && row.jobStatus === JobStatus.Queued
    )
    .modify((row: CreateImageJob) => {
      row.initWaitTime = Math.max(row.initWaitTime ?? 0, wait)
      row.timestamp = Date.now()
      row.wait_time = wait
      row.queue_position = position
    })
}

export const deletePendingJobFromDb = async (jobId: string) => {
  await db.pending.where('jobId').equals(jobId).delete()
}

export const deleteInvalidPendingJobs = async () => {
  // Missing and empty statuses do not appear above '' in the status index.
  // Avoid decoding thumbnails and source images for an already healthy queue.
  const library = db
  await library.transaction('rw', library.pending, async () => {
    const table = library.pending
    const [total, valid] = await Promise.all([
      table.count(),
      table.where('jobStatus').above('').count()
    ])
    if (total === valid) return
    const [ids, indexed]: [number[], number[]] = await Promise.all([
      table.toCollection().primaryKeys(),
      table.where('jobStatus').above('').primaryKeys()
    ])
    const good = new Set(indexed)
    const candidates = await table.bulkGet(ids.filter((id) => !good.has(id)))
    await table.bulkDelete(
      candidates
        .filter((row: CreateImageRequest) => !row.jobStatus)
        .map((row: CreateImageRequest) => row.id)
    )
  })
}

const localStatus = {
  done: JobStatus.Done,
  error: JobStatus.Error,
  pending: JobStatus.Waiting,
  stale: JobStatus.Done
}
export type ClearScope = keyof typeof localStatus

// Select and remove in one write transaction. Only queued rows need to be
// decoded to distinguish local cleanup from cancellation on the Horde.
export async function removePendingRows(scope: ClearScope) {
  const table = db.pending
  return db.transaction('rw', table, async () => {
    const removed: number[] = await table
      .where('jobStatus')
      .equals(localStatus[scope])
      .primaryKeys()
    const batches: PendingBatch[] = []
    if (scope === 'pending' || scope === 'stale') {
      const queued: PendingBatch[] = await table
        .where('jobStatus')
        .equals(JobStatus.Queued)
        .toArray()
      for (const job of queued) {
        if (!isBatchRequest(job)) removed.push(job.id)
        // Startup cleanup must leave acknowledged requests running.
        else if (scope === 'pending') batches.push(job)
      }
    }
    if (removed.length) await table.bulkDelete(removed)
    return { removed, batches }
  })
}
