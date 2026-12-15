import type { CreateImageJob } from '_types'
import { db } from 'app/_db/dexie'
import { appInfoStore } from 'app/_store/appStore'
import { isAppActive } from './appUtils'
import { isBatchRequest } from './batchRequests'
import { checkBatchJob } from './batchJobs'
import { checkImageJob, recordQueuePosition } from './singleImageStatus'
import { completeSingleImage } from './singleImageCompletion'

// Keep one lazy entry point for the scheduler, cancellation and recovery.
export { sendJobToApi } from './imageSubmission'
export { downloadBatch } from './batchDownloads'

export async function checkCurrentJob(job: CreateImageJob) {
  if (!isAppActive() || !job?.jobId) return
  if (isBatchRequest(job)) return checkBatchJob(job)

  if (job.singleDownloadRetry) {
    if (appInfoStore.state.storageQuotaLimit) return { success: false }
    if (Date.now() < job.singleDownloadRetry.retryAt)
      return { success: false, status: 'IMAGE_DOWNLOAD_RETRY' }
    if (job.singleDownloadRetry.source) return completeSingleImage(job)
  }

  const library = db
  const check = await checkImageJob(job)
  if (library !== db) return { newImage: false }
  // Keep the accepted request pollable until there is space to save it.
  if (appInfoStore.state.storageQuotaLimit) return { success: false }
  if (check.status === 'NOT_FOUND')
    return { success: false, status: check.status }
  if (check.done) return completeSingleImage(job)
  if (check.success) await recordQueuePosition(job, check)
  return { newImage: false }
}
