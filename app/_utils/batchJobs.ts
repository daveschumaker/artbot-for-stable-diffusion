/**
 * Polling and saving for batched AI Horde requests (params.n > 1 is allowed).
 *
 * One pending row tracks the Horde request while it runs. Every finished
 * image is saved as its own completed row, with `jobId` set to the Horde's
 * id for that generation, so the gallery, image page, delete and favorites
 * keep working on one image per `jobId`. Each image also gets a Done row in
 * the pending table, as a single-image request would.
 *
 * The request row goes away once every image is saved. If some can't be
 * (censored, faulted, failed downloads, or the Horde dropped them), it stays
 * as an Error row whose batchSize is the number still missing, so Retry only
 * pays for those.
 */
import { checkImageStatus } from 'app/_api/checkImageStatus'
import { backupBusy } from 'app/_backup/platform'
import { db } from 'app/_db/dexie'
import { deletePendingJobFromApi } from 'app/_api/deletePendingJobFromApi'
import { appInfoStore, setStorageQuotaLimit } from 'app/_store/appStore'
import { collectImages, finishRequest } from './batchResults'
import {
  failures,
  savedIds,
  type PendingBatch,
  type HordeStatus
} from './batchState'
import {
  deletePendingJob,
  getPendingJob,
  setPendingJob,
  refreshPendingJobFromDb,
  refreshPolledBatch,
  updatePendingJobV2
} from 'app/_controllers/pendingJobsCache'
import { JobStatus } from '_types'
import { clientHeader, getApiHostServer } from './appUtils'
import { isBatchRequest, requestedImageCount } from './batchRequests'
import {
  prepareBatchCancellation,
  reserveBatchStatusFetch,
  retryFailedBatch
} from 'app/_db/batchTransactions'
import { getPendingJobById, updatePendingJobInDexie } from 'app/_db/pendingJobs'

// The Horde allows 10 status calls a minute per request.
const STATUS_MIN_INTERVAL_MS = 6500
// While a batch is still running, fetch the images finished so far this often.
const PARTIAL_STATUS_INTERVAL_MS = 15000
// A new request can briefly 404 before the Horde has registered it.
const NOT_FOUND_GRACE_MS = 60 * 1000

const receiptKey = (library: string, job: { id: number; jobId: string }) =>
  'ArtBotBatchCancellation:' + JSON.stringify([library, job.id, job.jobId])

function readCancellationReceipt(key: string): HordeStatus | undefined {
  try {
    const data = JSON.parse(localStorage.getItem(key) || 'null')
    if (Array.isArray(data?.generations)) return data
  } catch {
    /* IndexedDB and the submitting tab may still hold the receipt. */
  }
}

async function persistCancellationReceipt(
  job: PendingBatch,
  data: HordeStatus,
  key: string
) {
  const confirmed = { batchCancelRequested: false, batchCancelStatus: data }
  setPendingJob({ ...job, ...confirmed })
  await updatePendingJobInDexie(job.id, confirmed)
  try {
    localStorage.removeItem(key)
  } catch {
    /* The indexed receipt is authoritative. */
  }
}

let statusCooldownUntil = 0

/** The request row's current state: the cache can be newer than a snapshot. */
const latest = (job: PendingBatch) => {
  const cached = getPendingJob(job.jobId) as PendingBatch | undefined
  return cached && cached.id === job.id ? cached : { ...job }
}

async function withBatchDeadline<T>(
  request: (signal: AbortSignal) => Promise<T>
) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30000)
  try {
    return await request(controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

const fetchStatus = async (
  requestId: string,
  signal: AbortSignal
): Promise<{ ok: true; data: HordeStatus } | { ok: false; status: string }> => {
  if (Date.now() < statusCooldownUntil) {
    return { ok: false, status: 'API_COOLDOWN' }
  }

  try {
    const res = await fetch(
      `${getApiHostServer()}/api/v2/generate/status/${requestId}`,
      {
        method: 'GET',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'Client-Agent': clientHeader()
        }
      }
    )
    if (res.status === 404) return { ok: false, status: 'NOT_FOUND' }
    if (res.status === 429) {
      statusCooldownUntil = Date.now() + 30000
      return { ok: false, status: 'WAITING_FOR_PENDING_REQUEST' }
    }
    if (!res.ok) return { ok: false, status: 'UNKNOWN_ERROR' }
    return { ok: true, data: await res.json() }
  } catch (err) {
    return { ok: false, status: 'UNKNOWN_ERROR' }
  }
}

function hasOutstandingResults(job: PendingBatch) {
  const accounted = new Set([
    ...savedIds(job),
    ...failures(job).map((f) => f.id)
  ])
  return job.batchResult?.generations?.some((gen) => !accounted.has(gen.id))
}

const handleNotFound = async (job: PendingBatch) => {
  const requested = requestedImageCount(job)
  const accounted = savedIds(job).length + failures(job).length

  if (job.batchResult && hasOutstandingResults(job)) {
    if (Date.now() < (job.batchDownloadRetryAt ?? 0)) return { success: false }
    return collectImages(
      job,
      { ...job.batchResult, done: true },
      { final: false }
    )
  }

  // Whatever wasn't saved before the Horde dropped the request is gone.
  if (accounted > 0) {
    await finishRequest(job, requested)
    return { success: false, status: 'NOT_FOUND' }
  }

  const age = Date.now() - (Number(job.timestamp) || 0)
  if (age > NOT_FOUND_GRACE_MS) {
    await updatePendingJobV2({
      ...job,
      jobStatus: JobStatus.Error,
      errorMessage:
        'Job has gone stale and has been removed from the Stable Horde backend. Retry?'
    })
  }
  return { success: false, status: 'NOT_FOUND' }
}

// Serialize result collection and cancellation. Each holder reloads the durable
// row before applying a response. Slow /check requests stay outside the lock.
const pendingOperations = new Map<number, Promise<unknown>>()
const withBatchLock = async <T>(
  id: number,
  run: () => Promise<T>
): Promise<T> => {
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request('artbot-batch-' + id, run)
  }
  const previous = pendingOperations.get(id) ?? Promise.resolve()
  const next = previous.catch(() => {}).then(run)
  pendingOperations.set(id, next)
  try {
    return await next
  } finally {
    if (pendingOperations.get(id) === next) pendingOperations.delete(id)
  }
}

export const checkBatchJob = async (
  snapshot: Pick<
    PendingBatch,
    'id' | 'jobId' | 'batchSize' | 'batchCancelStatus' | 'batchCancelRequested'
  >
) => {
  if (!snapshot?.jobId || !isBatchRequest(snapshot)) return
  const check =
    snapshot.batchCancelStatus || snapshot.batchCancelRequested
      ? undefined
      : await withBatchDeadline((signal) =>
          checkImageStatus(snapshot.jobId, { cacheNotFound: false, signal })
        )

  return withBatchLock(snapshot.id, async () => {
    if (backupBusy()) return { success: false }
    const row: PendingBatch | undefined = await getPendingJobById(snapshot.id)
    if (
      !row ||
      row.jobId !== snapshot.jobId ||
      ![JobStatus.Queued, JobStatus.Processing].includes(row.jobStatus)
    ) {
      await refreshPendingJobFromDb(snapshot.id, snapshot.jobId)
      return
    }
    // A quota failure can leave the DELETE receipt in memory until space is freed.
    const receipt =
      row.batchCancelStatus ??
      getPendingJob(row.jobId)?.batchCancelStatus ??
      readCancellationReceipt(receiptKey(db.name, row))
    const job = receipt ? { ...row, batchCancelStatus: receipt } : row
    refreshPolledBatch(job)
    if (receipt) {
      if (appInfoStore.state.storageQuotaLimit) return { success: false }
      if (!row.batchCancelStatus)
        await persistCancellationReceipt(row, receipt, receiptKey(db.name, row))
      if (Date.now() < (row.batchDownloadRetryAt ?? 0))
        return { success: false }
      return collectImages(job, receipt, { final: true })
    }
    if (row.batchCancelRequested) {
      if (Date.now() < (row.batchCancelRetryAt ?? 0)) return { success: false }
      return cancelAcknowledgedBatch(row, false)
    }
    if (check) return applyBatchCheck(job, check)
  })
}

const applyBatchCheck = async (
  job: PendingBatch,
  check: Awaited<ReturnType<typeof checkImageStatus>>
) => {
  const requestId = job.jobId

  if (appInfoStore.state.storageQuotaLimit) {
    // Keep the acknowledged request queued for saving after space is freed.
    return { success: false }
  }

  // Retry a known URL even if polling fails or the status endpoint is throttled.
  const retryKnown = () => {
    if (
      job.batchResult &&
      hasOutstandingResults(job) &&
      Date.now() >= (job.batchDownloadRetryAt ?? 0)
    )
      return collectImages(job, job.batchResult, { final: false })
  }

  if (!check.success) {
    if (check.status === 'NOT_FOUND') return handleNotFound(job)
    return retryKnown() ?? { success: false, status: check.status }
  }

  const waitTime = Number(check.wait_time) || 0
  const processing = Number(check.processing) || 0
  const waiting = Number(check.waiting) || 0
  const progress = {
    initWaitTime: Math.max(job.initWaitTime || 0, waitTime),
    wait_time: waitTime,
    queue_position: check.queue_position,
    is_possible: check.is_possible,
    batchFinished: Number(check.finished) || 0,
    batchProcessing: processing,
    batchWaiting: waiting,
    jobStatus: processing
      ? JobStatus.Processing
      : waiting
        ? JobStatus.Queued
        : job.jobStatus
  }
  if (
    Object.entries(progress).some(
      ([key, value]) => job[key as keyof PendingBatch] !== value
    )
  ) {
    await updatePendingJobInDexie(job.id, progress)
    Object.assign(job, progress)
    setPendingJob(job)
  }

  const accounted = savedIds(job).length + failures(job).length
  const finishedNow = check.done === true || check.faulted === true
  const interval = finishedNow
    ? STATUS_MIN_INTERVAL_MS
    : PARTIAL_STATUS_INTERVAL_MS
  if (
    (!finishedNow && progress.batchFinished <= accounted) ||
    Date.now() < statusCooldownUntil ||
    Date.now() - (job.batchStatusFetchedAt ?? 0) < interval
  )
    return retryKnown() ?? { newImage: false }
  const started = await reserveBatchStatusFetch(job.id, requestId, interval)
  if (started === undefined) return { newImage: false }
  job.batchStatusFetchedAt = started
  setPendingJob(job)
  const status = await withBatchDeadline((signal) =>
    fetchStatus(requestId, signal)
  )
  if (!status.ok) {
    if (status.status === 'NOT_FOUND') return handleNotFound(latest(job))
    return retryKnown() ?? { newImage: false }
  }

  return collectImages(job, status.data, { final: false })
}

export const retryBatchJob = async (job: PendingBatch) => {
  if (
    job.jobStatus === JobStatus.Queued ||
    job.jobStatus === JobStatus.Processing
  )
    return checkBatchJob(job)
  if (job.jobStatus !== JobStatus.Error) return
  await retryFailedBatch(job.id, job.jobId)
  await refreshPendingJobFromDb(job.id, job.jobId)
}

/**
 * Cancels a pending row, on the Horde too if it's running there. For a
 * batched request, images that finished before cancelling are still saved.
 */
export const cancelPendingJob = async (
  job: PendingBatch,
  allowDiscard = false,
  scope: 'explicit' | 'queued-only' = 'explicit'
) => {
  if (!job?.jobId) return

  const serverHasJob =
    job.jobStatus === JobStatus.Queued || job.jobStatus === JobStatus.Processing

  if (!isBatchRequest(job)) {
    // Single-image requests: cancel on the Horde without waiting, as before.
    if (serverHasJob) deletePendingJobFromApi(job.jobId)
    deletePendingJob(job.jobId)
    return
  }

  return withBatchLock(job.id, async () => {
    const receipt =
      latest(job).batchCancelStatus ??
      readCancellationReceipt(receiptKey(db.name, job))
    const current = await prepareBatchCancellation(
      job.id,
      scope === 'queued-only' ? job.jobId : undefined
    )
    await refreshPendingJobFromDb(job.id, job.jobId)
    if (!current || current.jobStatus === JobStatus.Requested) return
    if (receipt && !current.batchCancelStatus)
      await persistCancellationReceipt(
        current,
        receipt,
        receiptKey(db.name, current)
      )
    return cancelAcknowledgedBatch(current, allowDiscard)
  })
}

const cancelAcknowledgedBatch = async (
  job: PendingBatch,
  allowDiscard: boolean
) => {
  const current = latest(job)
  if (current.batchCancelStatus) {
    if (
      allowDiscard &&
      window.confirm(
        'Discard the remaining unsaved images from this cancelled batch?'
      )
    ) {
      await deletePendingJob(job.jobId)
      return
    }
    return collectImages(current, current.batchCancelStatus, { final: true })
  }

  // Persist the user's intent before sending DELETE. A reload or a dropped
  // response must retry the cancellation against the same Horde request.
  const retryDelay = Math.min(
    60000,
    (current.batchCancelRetryDelay || 2500) * 2
  )
  const intent = {
    batchCancelRequested: true,
    batchCancelRetryDelay: retryDelay,
    batchCancelRetryAt: Date.now() + retryDelay
  }
  await updatePendingJobInDexie(job.id, intent)
  setPendingJob({ ...current, ...intent })
  const library = db.name
  const key = receiptKey(library, job)
  const { success, data, status } = await withBatchDeadline((signal) =>
    deletePendingJobFromApi(job.jobId, signal)
  )
  if (
    status === 404 &&
    db.name === library &&
    Date.now() - (job.timestamp ?? 0) > NOT_FOUND_GRACE_MS
  ) {
    const explanation =
      "AI Horde no longer has this request. ArtBot couldn't confirm which remaining images finished before cancellation. Review your gallery before retrying."
    const pending = latest(job)
    if (pending.batchResult && hasOutstandingResults(pending)) {
      return collectImages(
        pending,
        { ...pending.batchResult, done: true },
        { final: false, explanation }
      )
    }
    await finishRequest(pending, requestedImageCount(job), explanation)
    return { success: false }
  }
  if (!success || !Array.isArray(data?.generations)) return { success: false }

  // DELETE may be our last opportunity to retrieve these download URLs.
  // Keep them through reloads until every usable generation has been saved.
  try {
    localStorage.setItem(key, JSON.stringify(data))
  } catch {
    /* Try IndexedDB even when localStorage is full. */
  }
  if (db.name !== library) return { success: false }
  const cancelled = {
    ...latest(job),
    batchCancelRequested: false,
    batchCancelStatus: data
  }
  try {
    await persistCancellationReceipt(cancelled, data, key)
  } catch (err: any) {
    if (err?.name === 'QuotaExceededError') setStorageQuotaLimit(true)
    return { success: false }
  }
  return collectImages(cancelled, data, { final: true })
}
