import { CREATE_NEW_JOB_INTERVAL } from '_constants'
import type { CreateImageJob } from '_types'
import { createImage, unconfirmedSubmission } from 'app/_api/createImage'
import { trackEvent } from 'app/_api/telemetry'
import {
  reconcilePendingJobs,
  refreshPendingJobFromDb,
  setPendingJob,
  updatePendingJobId
} from 'app/_controllers/pendingJobsCache'
import {
  acknowledgeSubmission,
  claimPendingJobForSubmission,
  rejectPendingSubmission,
  type SubmissionFailure
} from 'app/_db/batchTransactions'
import { db } from 'app/_db/dexie'
import { recordInitialQueuePosition } from 'app/_db/pendingJobs'
import type { BatchClaim } from './batchAcknowledgements'
import { checkBatchJob } from './batchJobs'
import { isBatchRequest } from './batchRequests'
import {
  submissionLockName,
  submittingJobIds,
  withBatchSubmission
} from './batchSubmissionOwner'
import { checkImageJob } from './singleImageStatus'

// A 429 applies to every POST in this tab, including the next job in a pass.
let retryDelay = CREATE_NEW_JOB_INTERVAL
let retryAt = 0

function backOff() {
  retryDelay = Math.min(60000, retryDelay * 2)
  retryAt = performance.now() + retryDelay
}

function requestParams(job: CreateImageJob) {
  const { steps, cfg_scale } = job
  return {
    ...job,
    numImages: job.numImages ?? 1,
    workflow: job.workflow || undefined,
    steps: isNaN(steps) || steps > 500 || steps < 1 ? 20 : steps,
    cfg_scale:
      isNaN(cfg_scale) || cfg_scale > 32 || cfg_scale < 1 ? 32 : cfg_scale
  }
}

// Only the current claim may return to Waiting or fail its siblings.
// Read all committed changes together, including a possible replacement.
async function rejectClaim(
  library: string,
  claim: BatchClaim,
  failure?: SubmissionFailure
) {
  const ids = await rejectPendingSubmission(library, claim, failure)
  if (library === db.name)
    await reconcilePendingJobs(ids.length ? ids : [claim.id])
}

async function acceptClaim(library: string, claim: BatchClaim, jobId: string) {
  // The POST succeeded. A failed write or first poll must never retry it.
  try {
    const job = await acknowledgeSubmission(library, claim, jobId)
    if (!job || library !== db.name) return
    if (job.id === claim.id) updatePendingJobId(claim.jobId, jobId)
    else await refreshPendingJobFromDb(claim.id, claim.jobId)
    setPendingJob(job)
    if (isBatchRequest(job)) {
      await checkBatchJob(job)
      return
    }

    const check = await checkImageJob(job)
    if (check.success && library === db.name) {
      await recordInitialQueuePosition(
        job.id,
        jobId,
        check.wait_time ?? 0,
        check.queue_position
      )
      await reconcilePendingJobs([job.id])
    }
  } catch (error) {
    console.warn(
      'Accepted request deferred until the library is writable',
      error
    )
    if (library === db.name)
      await refreshPendingJobFromDb(claim.id, claim.jobId)
  }
}

async function submitJob(library: string, job: CreateImageJob) {
  if (library !== db.name) return
  const claim: (CreateImageJob & { requestedAt: number }) | null =
    await claimPendingJobForSubmission(job.id, job.jobId)
  if (library !== db.name) return
  if (!claim) {
    await refreshPendingJobFromDb(job.id, job.jobId)
    return
  }
  setPendingJob(claim)
  // Another POST can be rate limited while this claim waits on IndexedDB.
  if (performance.now() < retryAt) return rejectClaim(library, claim)

  let result
  try {
    result = await createImage(requestParams(claim))
  } catch (error) {
    await rejectClaim(library, claim, {
      message: unconfirmedSubmission,
      failSiblings: false,
      acceptanceUnknown: true
    })
    trackEvent({
      event: 'ERROR',
      action: 'SEND_TO_API_ERROR',
      data: {
        jobId: claim.jobId,
        errMessage: error instanceof Error ? error.message : ''
      }
    })
    return { success: false, status: 'UNABLE_TO_SEND_IMAGE_REQUEST' }
  }

  const { success, jobId, status, message = '' } = result
  if (success && jobId) {
    if (performance.now() >= retryAt) retryDelay = CREATE_NEW_JOB_INTERVAL
    await acceptClaim(library, claim, jobId)
    return { success: true }
  }

  if (status === 'MAX_REQUEST_LIMIT' || status === 'WAITING_FOR_PENDING_JOB') {
    if (status === 'MAX_REQUEST_LIMIT') backOff()
    await rejectClaim(library, claim)
    return
  }

  const failSiblings =
    status !== 'UNKNOWN_ERROR' &&
    status !== 'QUESTIONABLE_PROMPT_ERROR' &&
    status !== 'INVALID_IMAGE_FROM_API'
  await rejectClaim(library, claim, {
    message,
    failSiblings: failSiblings && !result.acceptanceUnknown,
    acceptanceUnknown: result.acceptanceUnknown
  })
  trackEvent({
    event: 'ERROR',
    action: 'UNABLE_TO_SEND_IMAGE_REQUEST',
    data: { jobId: claim.jobId, status, messageFromApi: message }
  })
  return {
    success: false,
    status: status || 'UNABLE_TO_SEND_IMAGE_REQUEST',
    message
  }
}

// Mark the local claim before awaiting locks or IndexedDB. An overlapping
// scheduler pass can then skip this job and use another available slot.
export async function sendJobToApi(job: CreateImageJob) {
  if (!job || submittingJobIds.has(job.id) || performance.now() < retryAt)
    return

  const library = db.name
  submittingJobIds.add(job.id)
  try {
    return await withBatchSubmission(submissionLockName(library, job), () =>
      submitJob(library, job)
    )
  } finally {
    submittingJobIds.delete(job.id)
  }
}
