import { JobStatus, type CreateImageJob, type GeneratedImage } from '_types'
import { isBatchRequest } from 'app/_utils/batchRequests'
import {
  completedCard,
  getImageDetails,
  putCompletedImage
} from './completedImages'
import { db } from './dexie'
import { queueImageCount } from './imageCounts'

type Owner = Pick<CreateImageJob, 'id' | 'jobId'>
export type SingleImageProgress = Partial<
  Pick<
    CreateImageJob,
    | 'jobStatus'
    | 'wait_time'
    | 'initWaitTime'
    | 'queue_position'
    | 'is_possible'
    | 'singleDownloadRetry'
  >
> & { errorMessage?: string; errorStatus?: string }

// Read inside the write transaction. An old poll must not replace a retry,
// restore a cleared card, or move a completed image back to Processing.
async function activeRequest(owner: Owner) {
  const row: CreateImageJob | undefined = await db.pending.get(owner.id)
  if (
    row?.jobId === owner.jobId &&
    !isBatchRequest(row) &&
    (row.jobStatus === JobStatus.Queued ||
      row.jobStatus === JobStatus.Processing)
  )
    return row
}

export function removeMissingSingleImage(owner: Owner) {
  return db.transaction('rw', db.pending, async () => {
    const row = await activeRequest(owner)
    // A late 404 from another tab must not discard a known download URL.
    if (row && !row.singleDownloadRetry?.source)
      await db.pending.delete(owner.id)
  })
}

export function updateSingleImageProgress(
  owner: Owner,
  changes: SingleImageProgress
) {
  return db.transaction('rw', db.pending, async () => {
    const row = await activeRequest(owner)
    if (!row) return
    if (row.singleDownloadRetry && changes.singleDownloadRetry) {
      // A stale poll from another tab can't restart the two-minute window.
      changes.singleDownloadRetry.firstFailureAt =
        row.singleDownloadRetry.firstFailureAt
    }
    await db.pending.update(owner.id, changes)
    return { ...row, ...changes }
  })
}

interface SingleResult {
  primary: GeneratedImage
  companion?: GeneratedImage & { jobId: string }
  canRate: boolean
  kudos: number
}

export async function saveSingleImage(owner: Owner, result: SingleResult) {
  const library = db
  const saved = await library.transaction(
    'rw',
    library.completed,
    library.pending,
    library.images,
    library.settings,
    async () => {
      const request = await activeRequest(owner)
      if (!request) return

      // A previous client may have saved the gallery image without its card.
      const { id, ...input } = request
      delete input.singleDownloadRetry
      const { primary, companion, canRate, kudos } = result
      const existing = await library.completed
        .where('jobId')
        .equals(owner.jobId)
        .first()
      const common = {
        ...input,
        timestamp: Date.now(),
        done: true,
        success: true,
        jobStatus: JobStatus.Done,
        canRate,
        kudos
      }
      const image = existing ?? {
        ...common,
        ...primary,
        sdxlCompanionJob: companion?.jobId
      }
      if (!existing) {
        await putCompletedImage(image)
        await queueImageCount(primary.hordeImageId)
        if (companion) {
          await putCompletedImage({ ...common, ...companion })
          await queueImageCount(companion.hordeImageId)
          await library.images.add({
            jobId: owner.jobId,
            base64String: companion.base64String,
            hordeImageId: companion.hordeImageId,
            type: 'ab-test',
            timestamp: common.timestamp
          })
        }
      }
      const card = { ...completedCard(image), id }
      await library.pending.put(card)
      return { card, added: !existing }
    }
  )
  if (library !== db || !saved) return
  getImageDetails.delete(owner.jobId)
  if (result.companion && saved.added)
    getImageDetails.delete(result.companion.jobId)
  return saved
}
