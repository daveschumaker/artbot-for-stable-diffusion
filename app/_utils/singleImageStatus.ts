import { JobStatus, type CheckImage, type CreateImageJob } from '_types'
import { checkImageStatus } from 'app/_api/checkImageStatus'
import {
  reconcilePendingJobs,
  setPendingJob
} from 'app/_controllers/pendingJobsCache'
import { db } from 'app/_db/dexie'
import {
  removeMissingSingleImage,
  updateSingleImageProgress,
  type SingleImageProgress
} from 'app/_db/singleImageTransactions'

// Both the first check after submission and later polls use the single-image
// 404 policy. Batches handle missing requests separately in batchJobs.
export async function checkImageJob(
  job: Pick<CreateImageJob, 'id' | 'jobId'>
): Promise<CheckImage> {
  const { jobId } = job
  if (!jobId?.trim()) return { success: false, status: 'Invalid jobId' }
  const library = db
  try {
    const data = await checkImageStatus(jobId)
    if (library === db && data.status === 'NOT_FOUND') {
      await removeMissingSingleImage(job)
      if (library === db) await reconcilePendingJobs([job.id])
    }
    if (!data.success) return { success: false, status: data.status ?? '' }
    return data
  } catch {
    return { success: false, status: 'SOME_ERROR' }
  }
}

export async function recordProgress(
  job: CreateImageJob,
  changes: SingleImageProgress
) {
  const library = db
  const row = await updateSingleImageProgress(job, changes)
  if (db !== library) return
  if (row) setPendingJob(row)
  else await reconcilePendingJobs([job.id])
}

export function recordQueuePosition(job: CreateImageJob, check: CheckImage) {
  const processing = check.processing === 1
  const waiting = !processing && check.waiting === 1
  const jobStatus = processing
    ? JobStatus.Processing
    : waiting
      ? JobStatus.Queued
      : job.jobStatus
  const wait = processing || waiting ? check.wait_time : job.wait_time
  const position = waiting ? check.queue_position : job.queue_position
  const initial = Math.max(job.initWaitTime ?? 0, wait ?? 0)
  if (
    jobStatus === job.jobStatus &&
    wait === job.wait_time &&
    position === job.queue_position &&
    initial === job.initWaitTime &&
    check.is_possible === job.is_possible
  )
    return
  return recordProgress(job, {
    jobStatus,
    wait_time: wait,
    queue_position: position,
    initWaitTime: initial,
    is_possible: check.is_possible
  })
}
