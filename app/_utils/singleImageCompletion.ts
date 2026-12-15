import {
  JobStatus,
  type CreateImageJob,
  type FinishedImageResponseError,
  type GeneratedImage
} from '_types'
import { getFinishedImage } from 'app/_api/getFinishedImage'
import { trackGaEvent } from 'app/_api/telemetry'
import {
  reconcilePendingJobs,
  setPendingJob
} from 'app/_controllers/pendingJobsCache'
import { db } from 'app/_db/dexie'
import { saveSingleImage } from 'app/_db/singleImageTransactions'
import {
  setNewImageReady,
  setShowImageReadyToast,
  setStorageQuotaLimit
} from 'app/_store/appStore'
import { userInfoStore } from 'app/_store/userStore'
import { logError, uuidv4 } from './appUtils'
import { promptMetadataText, withPromptMetadata } from './promptMetadata'
import { recordProgress } from './singleImageStatus'
import { canRetryDownload, DOWNLOAD_RETRY_INTERVAL_MS } from './downloadRetry'

const WORKER_GRACE_MS = 60000

async function handleFailure(
  job: CreateImageJob,
  error: FinishedImageResponseError
) {
  const { status, message } = error
  if (status === 'INVALID_IMAGE_FROM_API') {
    // A new submission would charge for the image again. Retry the download.
    const now = Date.now()
    const firstFailureAt = job.singleDownloadRetry?.firstFailureAt ?? now
    if (canRetryDownload(firstFailureAt, now)) {
      await recordProgress(job, {
        singleDownloadRetry: {
          firstFailureAt,
          retryAt: now + DOWNLOAD_RETRY_INTERVAL_MS,
          source: error.retrySource
        }
      })
      return { success: false, status: 'IMAGE_DOWNLOAD_RETRY' }
    }
    await recordProgress(job, {
      singleDownloadRetry: undefined,
      jobStatus: JobStatus.Error,
      errorMessage: message
    })
    return { success: false, status }
  }

  const censored = status === 'JOB_CANCELED_CENSORED'
  if (!censored && status !== 'WORKER_GENERATION_ERROR')
    return { newImage: false }
  if (Date.now() - (job.timestamp ?? 0) > WORKER_GRACE_MS) {
    await recordProgress(job, {
      singleDownloadRetry: undefined,
      jobStatus: JobStatus.Error,
      errorStatus: censored ? status : undefined,
      errorMessage: censored
        ? 'The GPU worker was unable to complete this request. Try again? (Error code: X)'
        : 'The worker GPU processing this request encountered an error. Retry?'
    })
  }
  return { success: false, status: 'NOT_FOUND' }
}

async function stamp(job: CreateImageJob, image: GeneratedImage) {
  const text = promptMetadataText(job, image.seed)
  const stamped = await withPromptMetadata(image.base64String, text)
  return stamped ? { ...image, base64String: stamped } : image
}

function notifyReady(job: CreateImageJob) {
  setNewImageReady(job.jobId)
  setShowImageReadyToast(true)
  trackGaEvent({
    action: 'img_received_from_api',
    params: {
      height: job.height,
      width: job.width,
      waitTime: job.jobTimestamp
        ? ((Date.now() - job.jobTimestamp) / 1000).toFixed(0)
        : 0
    }
  })
}

export async function completeSingleImage(job: CreateImageJob) {
  const library = db
  const result = await getFinishedImage(
    job.jobId,
    job.singleDownloadRetry?.source
  )
  if (library !== db) return { newImage: false }
  if ('status' in result) return handleFailure(job, result)

  // Legacy SDXL comparisons can include a companion. A failed download
  // must not displace a usable image from the primary gallery entry.
  const [first, second] = result.generations.filter(
    (image): image is GeneratedImage =>
      'base64String' in image && !!image.base64String
  )
  if (!first) return { newImage: false }
  const primary = await stamp(job, first)
  const companion = second
    ? { ...(await stamp(job, second)), jobId: uuidv4() }
    : undefined
  if (library !== db) return { newImage: false }

  let saved
  try {
    saved = await saveSingleImage(job, {
      primary,
      companion,
      canRate: result.canRate,
      kudos: result.kudos
    })
  } catch (error) {
    if (library !== db) return { newImage: false }
    if (error instanceof Error && error.name === 'QuotaExceededError')
      setStorageQuotaLimit(true)
    void logError({
      path: window.location.href,
      errorMessage: 'Unable to save completed image and queue card',
      errorInfo: error instanceof Error ? error.message : String(error),
      errorType: 'client-side',
      username: userInfoStore.state.username
    }).catch(() => {})
    return { success: false }
  }
  if (library !== db) return { newImage: false }
  if (!saved) {
    await reconcilePendingJobs([job.id])
    return { newImage: false }
  }
  setPendingJob(saved.card)
  if (!saved.added) return { newImage: false }
  notifyReady(job)
  return { success: true, jobId: job.jobId, newImage: true }
}
