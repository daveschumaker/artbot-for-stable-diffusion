import type { ExportProgress } from 'dexie-export-import/dist/export'

import { db } from 'app/_db/dexie'
import AppSettings from 'app/_data-models/AppSettings'
import {
  setStorageQuotaLimit,
  setUnsupportedBrowser
} from 'app/_store/appStore'
import { JobStatus } from '_types'
import { SourceProcessing } from './promptUtils'
import {
  deletePendingJobs,
  setPendingJob,
  refreshPendingJobFromDb
} from 'app/_controllers/pendingJobsCache'
import { isBatchRequest } from './batchRequests'
import { batchFields, type PendingBatch } from './batchState'
import {
  batchAcknowledgements,
  rememberAcknowledgement,
  forgetAcknowledgement
} from './batchAcknowledgements'
import CreateImageRequest from 'app/_data-models/CreateImageRequest'
import {
  activeBatchSubmissions,
  submissionLockName
} from './batchSubmissionOwner'

interface ThumbnailProgress {
  total: number
  current: number
  state?: string
}

// Compatibility entry points share the staged recovery engine with Settings.
export const dbImport = async (blob: Blob) => {
  const { appBackup } = await import('app/_backup')
  const report = await appBackup().restore([blob])
  db.close()
  return report
}

export const dbExport = async (
  onProgress?: (progress: ExportProgress) => void
) => {
  const { appBackup } = await import('app/_backup')
  return appBackup().exportCompatibility(onProgress)
}

export const addImageToDexie = async ({
  base64String,
  hordeImageId = '',
  jobId,
  type,
  force
}: {
  base64String: string
  hordeImageId: string
  jobId: string
  type?: string
  force?: boolean
}) => {
  if (force) {
    await db.images.put({
      jobId,
      base64String,
      hordeImageId,
      type,
      timestamp: Date.now()
    })
  } else {
    await db.images.add({
      jobId,
      base64String,
      hordeImageId,
      type,
      timestamp: Date.now()
    })
  }
}

export const deleteImageFromDexie = async (jobId: string) => {
  await db.images.where('jobId').equals(jobId).delete()
}

export const getJobImagesFromDexie = async (jobId: string) => {
  return await db.images.where('jobId').equals(jobId).toArray()
}

export const generateThumbnails = async (
  cb: (progress: ThumbnailProgress) => void = () => {},
  signal?: AbortSignal
) => {
  const [{ appBackup }, { rebuildThumbnails }] = await Promise.all([
    import('app/_backup'),
    import('app/_db/maintenance')
  ])
  return rebuildThumbnails(appBackup(), { onProgress: cb, signal })
}

export const setDefaultPrompt = async (prompt: string) => {
  const result = (await getDefaultPrompt()) || []
  const [defaultPrompt] = result

  if (!defaultPrompt || !defaultPrompt.timestamp) {
    await db.prompts.add({
      prompt,
      promptType: 'default',
      timestamp: Date.now()
    })
  } else if (defaultPrompt.id) {
    await db.prompts.update(defaultPrompt.id, {
      prompt,
      promptType: 'default',
      timestamp: Date.now()
    })
  }

  return defaultPrompt
}

export const getDefaultPrompt = async () => {
  try {
    return (
      (await db?.prompts
        ?.where({ promptType: 'default' })
        .limit(1)
        ?.toArray()) || []
    )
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

export const getPrompts = async (promptType: string, promptType2?: string) => {
  return (
    (await db?.prompts
      ?.orderBy('id')
      ?.filter(function (prompt: { promptType: string }) {
        if (promptType2 && prompt.promptType === promptType2) {
          return true
        }

        return prompt.promptType === promptType
      })
      ?.reverse()
      ?.toArray()) || []
  )
}

// Fix interesting race condition where pending jobs appear in "all" jobs,
// but no actual items are visible.
export const deleteStalePending = async () => {
  return await db?.pending
    ?.filter(function (job: { jobStatus: string }) {
      return !job.jobStatus
    })
    ?.delete()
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

// Useful for fetching date user first used site.
export const fetchFirstCompletedJob = async () => {
  return await db?.completed?.orderBy('id')?.limit(1).first()
}

export const _allCompletedJobs = async () => {
  return await db?.completed?.orderBy('id')?.toArray()
}

export const deleteDoneFromPending = async () => {
  await db.pending.where('jobStatus').equals(JobStatus.Done).delete()
}

export const deleteQueuedFromPending = async () => {
  const removed = await db.transaction('rw', db.pending, async () => {
    const jobs = await db.pending
      .where('jobStatus')
      .equals(JobStatus.Queued)
      .filter((job: CreateImageRequest) => !isBatchRequest(job))
      .toArray()
    await db.pending.bulkDelete(jobs.map((job: any) => job.id))
    return jobs
  })
  for (const job of removed) await refreshPendingJobFromDb(job.id, job.jobId)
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

export const bulkDeleteImages = async (images: Array<string>) => {
  return db.completed.bulkDelete(images)
}

export const countCompletedJobs = async () => {
  return await db?.completed?.orderBy('timestamp').count()
}

const isText2Img = (entry: any) =>
  !entry.img2img &&
  (!entry.source_processing ||
    entry.source_processing === SourceProcessing.Prompt)

export const countFilterCompleted = async ({
  filterType = 'favorited',
  model = ''
} = {}) => {
  const filterFunc = (entry: any) => {
    if (filterType === 'model') {
      if (entry?.models && entry?.models?.indexOf(model) >= 0) {
        return true
      }

      if (entry?.model && entry?.model?.indexOf(model) >= 0) {
        return true
      }

      return false
    }

    if (filterType === 'favorited') {
      return entry.favorited === true
    }

    if (filterType === 'unfavorited') {
      return entry.favorited !== true
    }

    if (filterType === 'text2img') {
      return isText2Img(entry)
    }

    if (filterType === 'img2img') {
      return (
        entry.img2img || entry.source_processing === SourceProcessing.Img2Img
      )
    }

    if (filterType === 'inpainting') {
      return entry.source_processing === SourceProcessing.InPainting
    }

    return true
  }

  return await db?.completed
    ?.orderBy('timestamp')
    .filter(function (entry: any) {
      return filterFunc(entry)
    })
    .count()
}

export const filterCompletedByModel = async (model: string) => {
  return await db?.completed
    ?.orderBy('timestamp')
    .filter(function (entry: any) {
      if (entry?.models && entry?.models?.indexOf(model) >= 0) {
        return true
      }

      if (entry?.model && entry?.model?.indexOf(model) >= 0) {
        return true
      }

      return false
    })
    .count()
}

export const filterCompletedJobs = async ({
  limit = 100,
  offset = 0,
  sort = 'new',
  filterType = 'favorited',
  model = '',
  // eslint-disable-next-line @typescript-eslint/no-unused-vars, no-unused-vars
  callback = (index: any) => {}
} = {}) => {
  let imageIndex = 1

  const filterFunc = (entry: any) => {
    callback(imageIndex)
    imageIndex++

    if (filterType === 'model') {
      if (entry.models && entry?.models?.indexOf(model) >= 0) {
        return true
      }

      if (entry.model && entry?.model?.indexOf(model) >= 0) {
        return true
      }

      return false
    }

    if (filterType === 'favorited') {
      return entry.favorited === true
    }

    if (filterType === 'unfavorited') {
      return entry.favorited !== true
    }

    if (filterType === 'text2img') {
      return isText2Img(entry)
    }

    if (filterType === 'img2img') {
      return (
        entry.img2img || entry.source_processing === SourceProcessing.Img2Img
      )
    }

    if (filterType === 'inpainting') {
      return (
        entry.source_processing === SourceProcessing.InPainting ||
        entry.source_mask
      )
    }

    if (filterType === 'upscaled') {
      return entry.upscaled === true
    }

    return true
  }

  if (sort === 'old') {
    return await db?.completed
      ?.orderBy('timestamp')
      .filter(function (entry: any) {
        return filterFunc(entry)
      })
      .offset(offset)
      .limit(limit)
      .toArray()
  } else {
    return await db?.completed
      ?.orderBy('timestamp')
      .filter(function (entry: any) {
        return filterFunc(entry)
      })
      .reverse()
      .offset(offset)
      .limit(limit)
      .toArray()
  }
}

export const fetchCompletedJobs = async ({
  limit = 100,
  offset = 0,
  sort = 'new'
} = {}) => {
  if (sort === 'old') {
    return await db?.completed
      ?.orderBy('timestamp')
      .offset(offset)
      .limit(limit)
      .toArray()
  } else {
    return await db?.completed
      ?.orderBy('timestamp')
      .reverse()
      .offset(offset)
      .limit(limit)
      .toArray()
  }
}

// Read only primary keys up front; hold one image record at a time while exporting.
export async function* iterateCompletedJobs({
  offset = 0,
  limit = 100,
  sort = 'new'
} = {}) {
  let collection = db.completed.orderBy('timestamp')
  if (sort !== 'old') collection = collection.reverse()
  const keys = await collection.offset(offset).limit(limit).primaryKeys()
  for (const key of keys) yield await db.completed.get(key)
}

export const fetchCompletedJobsById = async (ids: string[] = []) => {
  return await db?.completed
    .where('jobId')
    .anyOf([...ids])
    .toArray()
}

export const fetchRelatedImages = async (
  parentJobId: string,
  limit: number = 100,
  sort?: string
) => {
  if (!limit) {
    limit = Infinity
  }

  if (sort === 'normal') {
    return await db?.completed?.where({ parentJobId }).limit(limit).toArray()
  } else {
    return await db?.completed
      ?.where({ parentJobId })
      .limit(limit)
      .reverse()
      .toArray()
  }
}

export const getParentJobDetails = async (jobId: string) => {
  const results: CreateImageRequest[] =
    (await fetchRelatedImages(jobId, 1, 'normal')) || []
  const details: CreateImageRequest = results[0] || {}
  return details
}

export const getPendingJobDetails = async (jobId: string) => {
  return await db.pending.where('jobId').equals(jobId).first()
}

export const updateCompletedJob = async (
  tableId: number,
  updatedObject: object
) => {
  db.completed.update(tableId, updatedObject)
}

// A claim older than this belongs to a tab that was reloaded or closed while
// sending the request. Live requests finish well within it.
const STALE_CLAIM_MS = 2 * 60 * 1000

/**
 * Recover accepted batches before expiring abandoned submission claims.
 * Only a claim with no known Horde ID can be offered for manual retry.
 */
export const failStaleRequestedJobs = async (
  isSubmitting: (id: number) => boolean = () => false
) => {
  const cutoff = Date.now() - STALE_CLAIM_MS
  const owners = await activeBatchSubmissions()
  const committed: { key: string; row: any }[] = []
  const count = await db.transaction('rw', db.pending, async () => {
    for (const { key, claim, hordeId } of batchAcknowledgements(db.name)) {
      const row = await attachAcceptedBatch(claim, hordeId)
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
      } else {
        continue
      }
      changed++
    }
    return changed
  })
  for (const { key, row } of committed) {
    forgetAcknowledgement(key)
    setPendingJob(row)
  }
  return count + committed.length
}

/** One pending row by table id. Unlike allPendingJobs, errors aren't hidden. */
export const getPendingJobById = (id: number) => db.pending.get(id)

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
      // When this tab took it. See failStaleRequestedJobs.
      requestedAt: Date.now()
    }
    await db.pending.put(claimed)
    return claimed
  })

// Waiting cancellation and POST acknowledgement must observe the same stored row
// as the tab which claimed it, even when another tab still shows a temporary ID.
export const prepareBatchCancellation = (
  id: number,
  queuedRequestId?: string
) =>
  db.transaction('rw', db.pending, async () => {
    const row = await db.pending.get(id)
    if (!row) return
    if (
      queuedRequestId !== undefined &&
      (row.jobId !== queuedRequestId || row.jobStatus !== JobStatus.Queued)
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

/** Only the submitting claim may reject itself or its waiting siblings. */
export const rejectBatchSubmission = async (
  library: string,
  claim: BatchClaim,
  failure?: { message: string; failSiblings: boolean }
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
    const affected = [{ id: row.id, jobId: row.jobId }]
    if (row.batchCancelRequested) await db.pending.delete(row.id)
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
            jobId: string
            jobStatus: JobStatus
            errorMessage?: string
          }) => {
            affected.push({ id: job.id, jobId: job.jobId })
            job.jobStatus = JobStatus.Error
            job.errorMessage = failure.message
          }
        )
    }
    return affected
  })
}

// Finalize exactly once. If an image could not be collected, keep its cost
// with a surviving generation as well as the independent total on the error.
export const settleBatch = (
  job: PendingBatch,
  failure?: { batchSize: number; errorMessage: string }
) =>
  db.transaction('rw', db.pending, db.completed, async () => {
    const row: PendingBatch | undefined = await db.pending.get(job.id)
    if (
      !row ||
      row.jobId !== job.jobId ||
      ![JobStatus.Queued, JobStatus.Processing].includes(row.jobStatus)
    )
      return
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

export const retryFailedBatch = (id: number, jobId: string) =>
  db.transaction('rw', db.pending, async () => {
    const row = await db.pending.get(id)
    if (
      row?.jobId === jobId &&
      row.jobStatus === JobStatus.Error &&
      !row.batchCancelStatus
    ) {
      await db.pending.update(id, {
        jobStatus: JobStatus.Waiting,
        errorMessage: undefined,
        batchKudosTotal: undefined,
        batchCancelRequested: false
      })
    }
  })

const acknowledgedRow = (row: any, jobId: string) => ({
  ...row,
  jobId,
  timestamp: Date.now(),
  batchKudosTotal: undefined,
  batchStatusFetchedAt: undefined,
  jobStatus: JobStatus.Queued
})

type BatchClaim = Parameters<typeof rememberAcknowledgement>[1]

// Called inside a pending-table write transaction. Never replace a newer claim.
// An accepted request whose claim was removed or superseded gets its own row:
// cancel that request and collect its already-finished images via normal polling.
const attachAcceptedBatch = async (claim: BatchClaim, jobId: string) => {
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
    batchCancelRequested: true,
    jobStatus: JobStatus.Queued
  }
  const detached: Record<string, any> = { ...recovered }
  delete detached.id
  const id = await db.pending.add(detached)
  return { ...detached, id }
}

export const acknowledgeBatch = async (
  library: string,
  claim: BatchClaim,
  jobId: string
) => {
  const key = rememberAcknowledgement(library, claim, jobId)
  if (library !== db.name) return
  const row = await db.transaction('rw', db.pending, () =>
    attachAcceptedBatch(claim, jobId)
  )
  forgetAcknowledgement(key)
  return row
}

export const addCompletedJobToDexie = async (imageDetails = {}) => {
  try {
    await db.transaction('rw', db.completed, async () => {
      const jobId = (imageDetails as { jobId?: string }).jobId
      if (jobId && (await db.completed.where('jobId').equals(jobId).first())) {
        return
      }
      await db.completed.put(Object.assign({}, imageDetails))
    })
  } catch (err: any) {
    console.log(`Uh oh! An error occurred!`)
    console.log(err.message)

    if (err.name === 'QuotaExceededError') {
      setStorageQuotaLimit(true)
    }
    throw err
  }
}

export const addPendingJobToDexie = async (jobDetails: CreateImageRequest) => {
  const jobExists = await getPendingJobDetails(jobDetails.jobId)

  if (!jobExists) {
    // Let Dexie assign a new auto-increment id.
    delete (jobDetails as { id?: number }).id

    const info = await db.pending.add(jobDetails)
    return info
  } else {
    const info = await db.pending.put({ ...jobDetails })
    return info
  }
}

/** Commit the full gallery image and its lightweight Pending card together. */
export const saveBatchImageAndCard = (
  owner: { id: number; jobId: string },
  image: Record<string, any>
) =>
  db.transaction('rw', db.completed, db.pending, async () => {
    const existing = await db.completed
      .where('jobId')
      .equals(image.jobId)
      .first()
    const request = await db.pending.get(owner.id)
    if (
      !request ||
      request.jobId !== owner.jobId ||
      ![JobStatus.Queued, JobStatus.Processing].includes(request.jobStatus)
    )
      throw new Error('Batch is no longer active')
    if (!existing) await db.completed.put(image)
    const ids: string[] = request.batchSavedIds ?? []
    if (!ids.includes(image.jobId)) {
      await db.pending.update(owner.id, {
        batchSavedIds: [...ids, image.jobId],
        batchKudosAssigned:
          (Number(request.batchKudosAssigned) || 0) +
          (Number((existing ?? image).kudos) || 0)
      })
    }
    const card = await db.pending.where('jobId').equals(image.jobId).first()
    if (card) return card
    const {
      jobId,
      hordeRequestId,
      parentJobId,
      thumbnail,
      timestamp,
      prompt,
      models,
      steps,
      sampler,
      width,
      height,
      favorited,
      upscaled,
      shareImagesExternally,
      userRating
    } = existing ?? image
    const details = {
      jobId,
      hordeRequestId,
      parentJobId,
      thumbnail,
      timestamp,
      prompt,
      models,
      steps,
      sampler,
      width,
      height,
      favorited,
      upscaled,
      shareImagesExternally,
      userRating,
      jobStatus: JobStatus.Done
    }
    const id = await db.pending.add(details)
    return { ...details, id }
  })

export const reserveBatchStatusFetch = (
  id: number,
  jobId: string,
  interval: number
) =>
  db.transaction('rw', db.pending, async () => {
    const row = await db.pending.get(id)
    const now = Date.now()
    if (
      row?.jobId !== jobId ||
      row.batchCancelRequested ||
      row.batchCancelStatus ||
      (row.jobStatus !== JobStatus.Processing &&
        row.jobStatus !== JobStatus.Queued) ||
      now - (row.batchStatusFetchedAt ?? 0) < interval
    )
      return
    await db.pending.update(id, { batchStatusFetchedAt: now })
    return now
  })

export const updatePendingJobInDexie = async (
  tableId: number,
  updatedObject: any
) => {
  return db.pending.update(tableId, updatedObject)
}

export const updateAllPendingJobs = async (
  parentJobId: string,
  updateFields: any
) => {
  await db.pending
    .filter((job: { parentJobId: string; jobStatus: string }) => {
      return (
        job.parentJobId === parentJobId && job.jobStatus === JobStatus.Waiting
      )
    })
    .modify((job: any) => {
      for (const [key, value] of Object.entries(updateFields)) {
        job[key] = value
      }
    })
}

export const updateCompletedJobByJobId = async (
  jobId: string = '',
  updateFields: any
) => {
  if (!jobId) return

  await db.completed
    .where('jobId')
    .equals(jobId)
    .modify((job: any) => {
      for (const [key, value] of Object.entries(updateFields)) {
        job[key] = value
      }
    })
}

export const deleteAllPendingErrors = async () => {
  await db.pending
    .filter(function (job: { jobStatus: string }) {
      if (job.jobStatus === JobStatus.Error) {
        console.log(`Found jobs with error, deleting`)
        return true
      }
    })
    .delete()

  deletePendingJobs(JobStatus.Error)
}

export const deleteAllPendingJobs = async () => {
  const { removed, batches } = await db.transaction(
    'rw',
    db.pending,
    async () => {
      const jobs = await db.pending
        .where('jobStatus')
        .anyOf(JobStatus.Waiting, JobStatus.Queued)
        .toArray()
      const removed = []
      const batches = []
      for (const job of jobs) {
        if (job.jobStatus === JobStatus.Queued && isBatchRequest(job)) {
          batches.push(job)
        } else {
          removed.push(job)
        }
      }
      await db.pending.bulkDelete(removed.map((job) => job.id))
      return { removed, batches }
    }
  )
  for (const job of removed) await refreshPendingJobFromDb(job.id, job.jobId)
  if (batches.length) {
    const { cancelPendingJob } = await import('./batchJobs')
    const results = await Promise.allSettled(
      batches.map((job) => cancelPendingJob(job, false, 'queued-only'))
    )
    const failed = results.find((result) => result.status === 'rejected')
    if (failed) throw failed.reason
  }
}

export const _getImageDetails = async (jobId: string) => {
  return await db.completed.where('jobId').equals(jobId).first()
}

// The modal and its children often ask for the same image together. Share a
// read for one second, scoped to the selected database even across restores.
const imageReads = new WeakMap<
  typeof db,
  Map<string, ReturnType<typeof _getImageDetails>>
>()
function readImageDetails(jobId: string) {
  let reads = imageReads.get(db)
  if (!reads) {
    reads = new Map()
    imageReads.set(db, reads)
  }
  const cached = reads.get(jobId)
  if (cached) return cached

  const read = _getImageDetails(jobId)
  reads.set(jobId, read)
  const expire = () => {
    // An edit may already have invalidated this read and started another.
    if (reads.get(jobId) === read) reads.delete(jobId)
  }
  setTimeout(expire, 1000)
  read.catch(expire)
  return read
}

export const getImageDetails = Object.assign(readImageDetails, {
  delete: (jobId: string) => imageReads.get(db)?.delete(jobId)
})

export const getNextImageDetails = async (timestamp: number) => {
  return await db.completed.where('timestamp').above(timestamp).limit(1).first()
}

export const getPrevImageDetails = async (timestamp: number) => {
  return await db.completed
    .where('timestamp')
    .below(timestamp)
    .reverse()
    .limit(1)
    .first()
}

export const deleteCompletedImage = async (jobId: string) => {
  await db.completed.where('jobId').equals(jobId).delete()
}

export const deleteCompletedImageById = async (id: number) => {
  await db.completed.where('id').equals(id).delete()
}

export const deletePendingJobFromDb = async (jobId: string) => {
  await db.pending.where('jobId').equals(jobId).delete()
}

export const imageCount = async () => {
  return await db.completed.count()
}

export const pendingCount = async () => {
  return await db.pending.count()
}

export const initDb = () => {
  // This does nothing other than to ensure this module is loaded and ready.
  // console.log(`Database loaded`)
}

declare const window: any
if (typeof window !== 'undefined') {
  window._artbotDb = db
  window._artbotDb.getImageDetails = getImageDetails
  window._artbotDb.imageCount = imageCount
}
