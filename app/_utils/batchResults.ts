import { trackGaEvent } from 'app/_api/telemetry'
import {
  setNewImageReady,
  setShowImageReadyToast,
  setStorageQuotaLimit
} from 'app/_store/appStore'
import {
  setPendingJob,
  refreshPendingJobFromDb,
  refreshPolledBatch
} from 'app/_controllers/pendingJobsCache'
import { requestedImageCount } from './batchRequests'
import { DOWNLOAD_RETRY_INTERVAL_MS } from './downloadRetry'
import {
  describeFailures,
  failureReason,
  failures,
  imageShare,
  isUnusable,
  mergeResult,
  savedIds,
  type HordeStatus,
  type PendingBatch
} from './batchState'
import { saveBatchImageAndCard, settleBatch } from 'app/_db/batchTransactions'
import { getPendingJobById, updatePendingJobInDexie } from 'app/_db/pendingJobs'
import { fetchCompletedJobsById } from './db'

export const finishRequest = async (
  job: PendingBatch,
  requested: number,
  explanation?: string
) => {
  const saved = savedIds(job)
  const failed = failures(job)
  const missing = requested - saved.length

  if (missing <= 0) {
    await settleBatch(job)
    await refreshPendingJobFromDb(job.id, job.jobId)
    return
  }

  // Count anything unaccounted for as not returned by the Horde.
  const reasons = [...failed]
  for (let i = reasons.length; i < missing; i++) {
    reasons.push({ id: `missing-${i}`, reason: 'missing' })
  }
  const summary = describeFailures(reasons.slice(0, missing))
  const errorMessage =
    saved.length > 0
      ? `${saved.length} of ${requested} images were saved. ${missing} couldn't be: ${summary}. Retry to request ${missing} more.`
      : requested === 1
        ? `The image couldn't be saved: ${summary}. Retry?`
        : `None of the ${requested} images could be saved: ${summary}. Retry?`

  await settleBatch(job, {
    batchSize: missing,
    errorMessage: explanation ? explanation + ' ' + errorMessage : errorMessage
  })
  await refreshPendingJobFromDb(job.id, job.jobId)
}

// A confirmed DELETE has no further status to fetch. Keep its results until
// collected or explicitly discarded. Ordinary downloads have a retry deadline.
export async function collectImages(
  job: PendingBatch,
  response: HordeStatus,
  { final, explanation }: { final: boolean; explanation?: string }
) {
  const requested = requestedImageCount(job)
  const status = mergeResult(job, response)
  const generations = status.generations ?? []
  const saved = new Set(savedIds(job))
  // A final receipt can refresh an expired download URL. Only reopen those
  // downloads, never images rejected by a worker or already saved.
  const returned = new Set(
    final
      ? response.generations
          ?.filter((gen) => gen?.img && !isUnusable(gen))
          .map((gen) => gen.id)
      : []
  )
  const failed = failures(job).filter(
    (failure) => failure.reason !== 'download' || !returned.has(failure.id)
  )
  const failedIds = new Set(failed.map((f) => f.id))
  const outstanding = generations.filter(
    (gen) => !saved.has(gen.id) && !failedIds.has(gen.id)
  )

  // Persist download URLs before doing any network or thumbnail work.
  if (!final && response !== job.batchResult) {
    await updatePendingJobInDexie(job.id, {
      batchResult: status,
      batchKudosTotal: status.kudos
    })
  } else if (final && status.kudos !== job.batchKudosTotal) {
    await updatePendingJobInDexie(job.id, { batchKudosTotal: status.kudos })
  }
  const stored = outstanding.length
    ? (await fetchCompletedJobsById(outstanding.map((gen) => gen.id))) || []
    : []
  for (const image of stored) {
    setPendingJob(await saveBatchImageAndCard(job, image))
    saved.add(image.jobId)
  }
  const incoming = []
  for (const [index, gen] of generations.entries()) {
    if (saved.has(gen.id) || failedIds.has(gen.id)) continue
    if (isUnusable(gen)) {
      failed.push({ id: gen.id, reason: failureReason(gen) })
    } else incoming.push({ gen, index })
  }
  const kudos = imageShare(job, status.kudos ?? 0, stored, incoming.length)
  let result
  try {
    // The sidebar imports cancellation, which can also collect results.
    // Only fetch the image pipeline once there are new images to save.
    if (incoming.length) {
      const { downloadBatch } = await import('./imageCache')
      result = await downloadBatch(job, incoming, kudos, final, saved)
    } else {
      result = {
        added: [],
        failed: [],
        retrying: false,
        firstFailures: { ...job.batchFirstFailures }
      }
    }
  } catch (error) {
    if ((error as Error).name === 'QuotaExceededError')
      setStorageQuotaLimit(true)
    await refreshPendingJobFromDb(job.id, job.jobId)
    return { success: false }
  }
  const { added, retrying, firstFailures } = result
  failed.push(...result.failed)
  const changes: Partial<PendingBatch> = {}
  if (failed.length !== failures(job).length) changes.batchFailures = failed
  if (!final && (job.batchFirstFailures || retrying)) {
    changes.batchFirstFailures = firstFailures
    changes.batchDownloadRetryAt = retrying
      ? Date.now() + DOWNLOAD_RETRY_INTERVAL_MS
      : undefined
  }
  if (final && retrying) {
    const delay = Math.min(60000, (job.batchDownloadRetryDelay || 2500) * 2)
    changes.batchDownloadRetryDelay = delay
    changes.batchDownloadRetryAt = Date.now() + delay
  }
  if (Object.keys(changes).length)
    await updatePendingJobInDexie(job.id, changes)
  const committed: PendingBatch | undefined = await getPendingJobById(job.id)
  if (!committed || committed.jobId !== job.jobId) return { success: false }
  refreshPolledBatch(committed)

  if (added.length > 0) {
    setNewImageReady(added[0])
    setShowImageReadyToast(true)
    trackGaEvent({
      action: 'img_received_from_api',
      params: {
        height: job.height,
        width: job.width,
        images: added.length,
        waitTime: job.jobTimestamp
          ? (Math.floor(Date.now() - job.jobTimestamp) / 1000).toFixed(0)
          : 0
      }
    })
  }

  if (final) {
    if (!retrying) {
      await settleBatch(committed)
      await refreshPendingJobFromDb(job.id, job.jobId)
    }
    return { success: !retrying }
  }
  const accounted = savedIds(committed).length + failed.length
  if (!retrying && (accounted >= requested || status.done || status.faulted)) {
    if (status.faulted) {
      for (let i = accounted; i < requested; i++)
        failed.push({ id: 'faulted-' + i, reason: 'faulted' })
    }
    await finishRequest(
      { ...committed, batchFailures: failed },
      requested,
      explanation
    )
  }
  return { success: true, jobId: job.jobId, newImage: added.length > 0 }
}
