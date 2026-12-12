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
import { fetchImageFromUrl } from 'app/_api/getFinishedImage'
import { trackGaEvent } from 'app/_api/telemetry'
import {
  appInfoStore,
  setNewImageReady,
  setShowImageReadyToast,
  setStorageQuotaLimit
} from 'app/_store/appStore'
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
import { initBlob } from './blobUtils'
import { isBatchRequest, requestedImageCount } from './batchRequests'
import {
  saveBatchImageAndCard,
  fetchCompletedJobsById,
  getImageDetails,
  getPendingJobById,
  prepareBatchCancellation,
  reserveBatchStatusFetch,
  retryFailedBatch,
  updatePendingJobInDexie
} from './db'
import { generateBase64Thumbnail } from './imageUtils'
import { promptMetadataText, withPromptMetadata } from './promptMetadata'

type FailureReason = 'censored' | 'faulted' | 'download' | 'missing'

interface BatchFailure {
  id: string
  reason: FailureReason
}

interface HordeGeneration {
  id: string
  img?: string
  seed?: string
  model?: string
  censored?: boolean
  state?: string
  worker_id?: string
  worker_name?: string
}

export interface HordeStatus {
  done?: boolean
  faulted?: boolean
  kudos?: number
  generations?: HordeGeneration[]
}

// The Horde allows 10 status calls a minute per request.
const STATUS_MIN_INTERVAL_MS = 6500
// While a batch is still running, fetch the images finished so far this often.
const PARTIAL_STATUS_INTERVAL_MS = 15000
// Keep retrying a finished image that won't download for this long. Giving up
// sooner makes the user pay for it again.
export const IMAGE_DOWNLOAD_RETRY_MS = 2 * 60 * 1000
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
  job: any,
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

const downloadFailures = new Map<string, number>()
let statusCooldownUntil = 0

/** Fields only the in-flight request row uses. Not copied onto images. */
const REQUEST_ONLY_FIELDS = [
  'id',
  'batchSize',
  'batchSavedIds',
  'batchFailures',
  'batchKudosAssigned',
  'batchStatusFetchedAt',
  'batchDownloadRetryDelay',
  'batchDownloadRetryAt',
  'batchCancelStatus',
  'batchCancelRequested',
  'batchCancelRetryAt',
  'batchCancelRetryDelay',
  'batchFinished',
  'batchProcessing',
  'batchWaiting',
  'errorMessage',
  'errorStatus',
  'requestedAt',
  'queue_position',
  'wait_time',
  'initWaitTime',
  'is_possible'
]

const savedIds = (job: any): string[] =>
  Array.isArray(job.batchSavedIds) ? [...job.batchSavedIds] : []

const failures = (job: any): BatchFailure[] =>
  Array.isArray(job.batchFailures) ? [...job.batchFailures] : []

const isUnusable = (gen: HordeGeneration) =>
  gen.censored === true || (gen.state !== undefined && gen.state !== 'ok')

const failureReason = (gen: HordeGeneration): FailureReason =>
  gen.censored || gen.state === 'censored' || gen.state === 'csam'
    ? 'censored'
    : 'faulted'

const describeFailures = (list: BatchFailure[]) => {
  const counts: Record<FailureReason, number> = {
    censored: 0,
    faulted: 0,
    download: 0,
    missing: 0
  }
  list.forEach(({ reason }) => counts[reason]++)
  const parts = []
  if (counts.censored) parts.push(`${counts.censored} censored by the worker`)
  if (counts.faulted) parts.push(`${counts.faulted} failed on the worker`)
  if (counts.download) parts.push(`${counts.download} failed to download`)
  if (counts.missing) parts.push(`${counts.missing} not returned by AI Horde`)
  return parts.join(', ')
}

/** The request row's current state: the cache can be newer than a snapshot. */
const latest = (job: any) => {
  const cached = getPendingJob(job.jobId)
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

/** Saves one finished image. Resolves to its completed row, or throws. */
const saveImage = async ({
  job,
  gen,
  base64String,
  batchIndex,
  kudos
}: {
  job: any
  gen: HordeGeneration
  base64String: string
  batchIndex: number
  kudos: number
}) => {
  initBlob()
  const seed = String(gen.seed ?? '')
  const stamped = await withPromptMetadata(
    base64String,
    promptMetadataText(job, seed)
  )
  const image = stamped || base64String
  const thumbnail = await generateBase64Thumbnail(image, gen.id)

  const request: Record<string, any> = { ...job }
  REQUEST_ONLY_FIELDS.forEach((field) => delete request[field])

  const row = {
    ...request,
    jobId: gen.id,
    hordeImageId: gen.id,
    hordeRequestId: job.jobId,
    batchIndex,
    base64String: image,
    thumbnail,
    seed,
    model: gen.model,
    worker_id: gen.worker_id,
    worker_name: gen.worker_name,
    censored: false,
    canRate: false,
    kudos,
    done: true,
    jobStatus: JobStatus.Done,
    timestamp: Date.now()
  }

  const card = await saveBatchImageAndCard(job, row)
  getImageDetails.delete(gen.id)
  setPendingJob(card)
  return card
}

const finishRequest = async (
  job: any,
  requested: number,
  explanation?: string
) => {
  const saved = savedIds(job)
  const failed = failures(job)
  const missing = requested - saved.length

  if (missing <= 0) {
    await deletePendingJob(job.jobId)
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

  await updatePendingJobV2({
    ...job,
    jobStatus: JobStatus.Error,
    errorMessage: explanation ? explanation + ' ' + errorMessage : errorMessage,
    // Retry asks only for the images that are still missing.
    batchSize: missing,
    batchSavedIds: [],
    batchFailures: [],
    batchKudosAssigned: 0
  })
}

/**
 * Downloads and saves every generation in `status` that isn't saved yet.
 * `final` means the Horde won't return anything more for this request.
 */
const collectImages = async (
  snapshot: any,
  status: HordeStatus,
  { final }: { final: boolean }
) => {
  let job = latest(snapshot)
  const requested = requestedImageCount(job)
  const generations = Array.isArray(status.generations)
    ? status.generations.filter((gen) => gen && gen.id)
    : []

  const known = new Set(savedIds(job))
  const saved = new Set(known)
  const failed = failures(job)
  const failedIds = new Set(failed.map(({ id }) => id))

  // Another tab may have saved some of these already.
  const stored = new Map<string, any>(
    (
      (await fetchCompletedJobsById(
        generations.filter((gen) => !known.has(gen.id)).map((gen) => gen.id)
      )) || []
    ).map((row: any) => [row.jobId, row])
  )

  // The Horde's `kudos` is the running total for the images finished so far,
  // not a per-request estimate. Each new image gets an equal share of what
  // earlier passes haven't already attributed, so the saved values add up to
  // the real cost however the images arrive.
  const recoveredKudos = [...stored.values()].reduce(
    (sum, row) => sum + (Number(row.kudos) || 0),
    0
  )
  const alreadyAttributed =
    (Number(job.batchKudosAssigned) || 0) + recoveredKudos
  // Checkpoint recovered IDs together with their cost, including on quota failure.
  for (const image of stored.values()) {
    setPendingJob(await saveBatchImageAndCard(job, image))
    saved.add(image.jobId)
  }
  const incoming = generations.filter(
    (gen) =>
      !failedIds.has(gen.id) &&
      !known.has(gen.id) &&
      !stored.has(gen.id) &&
      !isUnusable(gen)
  )
  const kudos =
    typeof status.kudos === 'number' && incoming.length > 0
      ? Math.max(0, status.kudos - alreadyAttributed) / incoming.length
      : 0

  const newImages: any[] = []
  let retryingDownload = false

  for (const [index, gen] of generations.entries()) {
    if (failedIds.has(gen.id) || saved.has(gen.id)) continue

    if (isUnusable(gen)) {
      failed.push({ id: gen.id, reason: failureReason(gen) })
      failedIds.add(gen.id)
      continue
    }

    const base64String = gen.img
      ? await fetchImageFromUrl(gen.img, 30000)
      : false
    if (!base64String) {
      if (final) {
        retryingDownload = true
        continue
      }
      const firstFailure = downloadFailures.get(gen.id) ?? Date.now()
      downloadFailures.set(gen.id, firstFailure)
      if (Date.now() - firstFailure < IMAGE_DOWNLOAD_RETRY_MS) {
        retryingDownload = true
        continue
      }
      downloadFailures.delete(gen.id)
      failed.push({ id: gen.id, reason: 'download' })
      failedIds.add(gen.id)
      continue
    }
    downloadFailures.delete(gen.id)

    let row
    try {
      row = await saveImage({
        job,
        gen,
        base64String,
        batchIndex: index,
        kudos
      })
    } catch (err: any) {
      if (err?.name === 'QuotaExceededError') setStorageQuotaLimit(true)
      await refreshPendingJobFromDb(job.id, job.jobId)
      return { success: false }
    }

    saved.add(gen.id)
    newImages.push(row)
  }

  const changes: Record<string, unknown> = {}
  if (failed.length !== failures(job).length) changes.batchFailures = failed
  if (final && retryingDownload) {
    const delay = Math.min(60000, (job.batchDownloadRetryDelay || 2500) * 2)
    changes.batchDownloadRetryDelay = delay
    changes.batchDownloadRetryAt = Date.now() + delay
  }
  if (Object.keys(changes).length)
    await updatePendingJobInDexie(job.id, changes)
  const committed = await getPendingJobById(job.id)
  if (!committed || committed.jobId !== job.jobId) return { success: false }
  job = committed
  refreshPolledBatch(job)

  if (newImages.length > 0) {
    setNewImageReady(newImages[0].jobId)
    setShowImageReadyToast(true)
    trackGaEvent({
      action: 'img_received_from_api',
      params: {
        height: job.height,
        width: job.width,
        images: newImages.length,
        waitTime: job.jobTimestamp
          ? (Math.floor(Date.now() - job.jobTimestamp) / 1000).toFixed(0)
          : 0
      }
    })
  }

  if (final) {
    if (!retryingDownload) await deletePendingJob(job.jobId)
    return { success: !retryingDownload }
  }

  const accounted = saved.size + failed.length
  if (
    accounted >= requested ||
    ((status.done || status.faulted) && !retryingDownload)
  ) {
    if (status.faulted) {
      // A faulted request won't produce the rest.
      job.batchFailures = [
        ...failed,
        ...Array.from(
          { length: Math.max(0, requested - accounted) },
          (_, i) => ({ id: `faulted-${i}`, reason: 'faulted' as const })
        )
      ]
    }
    await finishRequest(job, requested)
  }

  return {
    success: true,
    jobId: job.jobId,
    newImage: newImages.length > 0
  }
}

const handleNotFound = async (job: any) => {
  const requested = requestedImageCount(job)
  const accounted = savedIds(job).length + failures(job).length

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

export const checkBatchJob = async (snapshot: any) => {
  if (!snapshot?.jobId || !isBatchRequest(snapshot)) return
  const check =
    snapshot.batchCancelStatus || snapshot.batchCancelRequested
      ? undefined
      : await withBatchDeadline((signal) =>
          checkImageStatus(snapshot.jobId, { cacheNotFound: false, signal })
        )

  return withBatchLock(snapshot.id, async () => {
    if (backupBusy()) return { success: false }
    const row = await getPendingJobById(snapshot.id)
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
  job: any,
  check: Awaited<ReturnType<typeof checkImageStatus>>
) => {
  const requestId = job.jobId

  if (appInfoStore.state.storageQuotaLimit) {
    // Keep the acknowledged request queued for saving after space is freed.
    return { success: false }
  }

  if (!check.success) {
    if (check.status === 'NOT_FOUND') return handleNotFound(job)
    return { success: false, status: check.status }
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
  if (Object.entries(progress).some(([key, value]) => job[key] !== value)) {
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
    (!finishedNow && job.batchFinished <= accounted) ||
    Date.now() < statusCooldownUntil ||
    Date.now() - (job.batchStatusFetchedAt ?? 0) < interval
  )
    return { newImage: false }
  const started = await reserveBatchStatusFetch(job.id, requestId, interval)
  if (started === undefined) return { newImage: false }
  job.batchStatusFetchedAt = started
  setPendingJob(job)
  const status = await withBatchDeadline((signal) =>
    fetchStatus(requestId, signal)
  )
  if (!status.ok) {
    if (status.status === 'NOT_FOUND') return handleNotFound(latest(job))
    return { newImage: false }
  }

  return collectImages(job, status.data, { final: false })
}

export const retryBatchJob = async (job: any) => {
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
  job: any,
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

const cancelAcknowledgedBatch = async (job: any, allowDiscard: boolean) => {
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
    Date.now() - job.timestamp > NOT_FOUND_GRACE_MS
  ) {
    await finishRequest(
      { ...latest(job), batchCancelRequested: false },
      requestedImageCount(job),
      "AI Horde no longer has this request. ArtBot couldn't confirm which remaining images finished before cancellation. Review your gallery before retrying."
    )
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
