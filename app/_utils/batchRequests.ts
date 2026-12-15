/**
 * Rules for batched AI Horde requests: one POST with params.n = batchSize,
 * returning up to batchSize images.
 *
 * Only pending rows created with the "Batch image requests" setting carry
 * `batchSize`. Every other row, including rows from older versions and
 * restored backups, is a single-image request. Their `numImages` field holds
 * the size of the whole submission and must never be sent as `n`, or a
 * request for 10 images would ask for 100.
 */

// The Horde rejects params.n above this ("21 is greater than the maximum of 20").
export const MAX_IMAGES_PER_REQUEST = 20

import { JobStatus } from '_types'

interface MaybeBatch {
  batchSize?: unknown
}

export const isBatchRequest = (job: MaybeBatch | null | undefined) =>
  typeof job?.batchSize === 'number' &&
  Number.isFinite(job.batchSize) &&
  job.batchSize >= 1

export const jobRecoveryLabel = (
  job: MaybeBatch & {
    jobStatus?: JobStatus
    singleDownloadRetry?: unknown
    batchCancelStatus?: unknown
    batchCancelRequested?: boolean
    batchFirstFailures?: Record<string, number>
  }
) => {
  if (job.jobStatus === JobStatus.Error || job.jobStatus === JobStatus.Done)
    return
  if (isBatchRequest(job)) {
    if (job.batchCancelStatus) return 'Saving finished images…'
    if (job.batchCancelRequested) return 'Cancelling…'
    if (!job.batchFirstFailures || !Object.keys(job.batchFirstFailures).length)
      return
  } else if (!job.singleDownloadRetry) return
  return 'Retrying download · no new request'
}

export function batchProgress(
  job: Partial<import('./batchState').PendingBatch>
) {
  if (!isBatchRequest(job)) return
  if (job.jobStatus === JobStatus.Error) {
    const cost = job.batchKudosTotal
      ? 'Horde cost ' + Number(job.batchKudosTotal.toFixed(2)) + ' kudos. '
      : ''
    return cost + 'Retry sends a new request and may cost kudos.'
  }
  if (
    job.batchCancelStatus ||
    job.batchCancelRequested ||
    job.batchProcessing === undefined
  )
    return
  return (
    job.batchProcessing +
    ' processing · ' +
    (job.batchWaiting ?? 0) +
    ' waiting'
  )
}

/** The `n` to send for a pending row. Anything that isn't a batch row is 1. */
export const requestedImageCount = (job: MaybeBatch | null | undefined) => {
  if (!isBatchRequest(job)) return 1
  return Math.min(Math.floor(job!.batchSize as number), MAX_IMAGES_PER_REQUEST)
}

/** Splits a submission of `total` images into Horde-sized requests. */
export const splitIntoRequests = (total: number) => {
  const sizes: number[] = []
  let remaining = Math.max(1, Math.floor(Number(total) || 1))
  while (remaining > 0) {
    const size = Math.min(remaining, MAX_IMAGES_PER_REQUEST)
    sizes.push(size)
    remaining -= size
  }
  return sizes
}

interface RandomnessInput {
  models?: string[]
  orientation?: string
  sampler?: string
}

/**
 * Whether each image needs its own request because something is picked at
 * random per image. One batched request can only make that pick once.
 * `triggerCount` is the number of trigger words that could be picked at
 * random for the model (only on the multi-model path, with model
 * autokeywords on).
 */
export const perImageReason = (params: RandomnessInput, triggerCount = 0) => {
  const models = params.models ?? []
  if (models.length === 0 || models.some((model) => !model)) return 'any model'
  if (models.includes('random')) return 'random models'
  if (params.orientation === 'random') return 'random orientations'
  if (params.sampler === 'random') return 'random samplers'
  if (triggerCount > 1) return 'random trigger words'
}
