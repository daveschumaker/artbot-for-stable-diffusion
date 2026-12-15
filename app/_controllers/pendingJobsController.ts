import { appInfoStore, setUnsupportedBrowser } from 'app/_store/appStore'
import { JobStatus } from '_types'
import { isAppActive } from 'app/_utils/appUtils'
import { isSubmittingJob } from 'app/_utils/batchSubmissionOwner'
import { sleep } from 'app/_utils/sleep'
import { POLL_COMPLETED_JOBS_INTERVAL } from '_constants'
import { pageIsPrimaryWindow } from 'app/_utils/primaryWindow'
import {
  getActivePendingJobs,
  initLoadPendingJobsFromDb,
  reconcilePendingJobs,
  recoverPendingSubmissions,
  getAllPendingJobs,
  pendingJobsRevision,
  refreshPendingJobFromDb
} from './pendingJobsCache'
import { watchPendingCommits } from './pendingJobsSync'
import AppSettings from 'app/_data-models/AppSettings'
let primary = false
let refreshOnFocus = false
let retryRefreshAt = Infinity
const polling = new Set<number>()

let pendingJobs: any = []
let enableDebugLogs = false

// An idle queue needs the index and claim recovery, but no image codecs or
// network handlers. Retry failed chunk downloads on the next scheduler pass.
let handlers: typeof import('app/_utils/imageCache') | undefined
async function loadHandlers() {
  try {
    handlers = await import('app/_utils/imageCache')
    return handlers
  } catch (error) {
    logDebug('Queue handlers unavailable', error)
  }
}

let isAppCurrentlyActive = isAppActive()

const logDebug = (message: string, obj?: any) => {
  if (enableDebugLogs) {
    if (obj) {
      console.log(`pendingJobsController: ${message}`)
      console.log(obj)
    } else {
      console.log(`pendingJobsController: ${message}`)
    }
  }
}

const getProcessingOrQueuedJobs = (jobs: any[]): any[] => {
  return jobs.filter((job: any) =>
    [JobStatus.Queued, JobStatus.Processing].includes(job.jobStatus)
  )
}

let lastRecovery = 0
let snapshotRevision = -1
export const fetchPendingImageJobs = async () => {
  const takeover = !primary && pageIsPrimaryWindow()
  primary = pageIsPrimaryWindow()
  if (takeover) refreshOnFocus = true
  if ((refreshOnFocus || Date.now() >= retryRefreshAt) && isAppActive()) {
    refreshOnFocus = false
    retryRefreshAt = Infinity
    try {
      await reconcilePendingJobs()
    } catch (error) {
      logDebug('Queue reconciliation deferred', error)
      retryRefreshAt = Date.now() + 5000
    }
  }
  if (Date.now() - lastRecovery > 10000 && isAppActive()) {
    lastRecovery = Date.now()
    try {
      await recoverPendingSubmissions(isSubmittingJob)
      // Another tab may already have committed a recovered Horde ID.
      for (const job of getAllPendingJobs(JobStatus.Requested))
        await refreshPendingJobFromDb(job.id, job.jobId)
    } catch (error) {
      logDebug('Claim recovery deferred', error)
    }
  }
  if (snapshotRevision !== pendingJobsRevision()) {
    snapshotRevision = pendingJobsRevision()
    pendingJobs = getActivePendingJobs()
  }
}

export const checkMultiPendingJobs = async (background = false) => {
  if (
    typeof window === 'undefined' ||
    pendingJobs.length === 0 ||
    !isAppCurrentlyActive ||
    !isAppActive()
  ) {
    return
  }

  let worker = handlers
  if (!worker) {
    if (!getProcessingOrQueuedJobs(pendingJobs).length) return
    worker = await loadHandlers()
    if (!worker || !isAppActive()) return
  }
  const processingOrQueued = getProcessingOrQueuedJobs(pendingJobs)
  // The submission cap can shrink while work is running. Keep polling every
  // accepted request, spacing starts but never waiting on another download.
  const checks: Promise<void>[] = []
  for (const job of processingOrQueued) {
    if (polling.has(job.id)) continue
    polling.add(job.id)
    const check = worker
      .checkCurrentJob(job)
      .then(() => {})
      .catch(async (error) => {
        logDebug('Job check deferred', error)
        await refreshPendingJobFromDb(job.id, job.jobId)
      })
      .finally(() => polling.delete(job.id))
    checks.push(check)
    await sleep(300)
  }
  if (!background) await Promise.all(checks)
}

/** @public jobLifecycle.test.ts loads this module with require(). */
export const createImageJobs = async () => {
  if (typeof window === 'undefined' || pendingJobs.length === 0) {
    return
  }

  if (
    !handlers &&
    !pendingJobs.some((job: any) => job.jobStatus === JobStatus.Waiting)
  )
    return
  const worker = handlers ?? (await loadHandlers())
  if (!worker) return

  if (appInfoStore.state.storageQuotaLimit) {
    logDebug(`Unable to request image. Storage Quota limit is full.`)
    return
  }

  if (!isAppActive()) {
    logDebug(`App is not active`)
    return
  }

  if (AppSettings.get('pauseJobQueue')) {
    logDebug(`job queue paused`)
    return
  }

  const slots =
    AppSettings.get('maxConcurrency') -
    getProcessingOrQueuedJobs(pendingJobs).length
  if (slots < 1) return
  const waiting = pendingJobs.filter(
    (job: any) =>
      job.jobStatus === JobStatus.Waiting && !isSubmittingJob(job.id)
  )
  for (const job of waiting.slice(0, Math.min(2, slots)))
    await worker.sendJobToApi(job)
  if (waiting.length) await fetchPendingImageJobs()
}

const updatePendingJobs = async () => {
  await fetchPendingImageJobs()
  await sleep(100)
  while (true) {
    await fetchPendingImageJobs()
    await sleep(100)
  }
}

const createPendingJobInterval = async () => {
  await fetchPendingImageJobs()
  createImageJobs()
  await sleep(1100)

  while (true) {
    await fetchPendingImageJobs()
    createImageJobs()
    await sleep(1100)
  }
}

const pendingJobCheckInterval = async () => {
  while (true) {
    await checkMultiPendingJobs(true)
    await sleep(POLL_COMPLETED_JOBS_INTERVAL)
  }
}

export const initPendingJobService = async () => {
  // Subscribe before the snapshot. Starting the loops earlier let takeover
  // race startup and read the same queue and stale claims twice.
  watchPendingCommits()
  try {
    await initLoadPendingJobsFromDb()
    primary = pageIsPrimaryWindow()
    lastRecovery = Date.now()
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes(
        'A mutation operation was attempted on a database that did not allow mutations'
      )
    )
      setUnsupportedBrowser(true)
    logDebug('Initial queue read deferred', error)
    refreshOnFocus = true
  }
  updatePendingJobs()
  pendingJobCheckInterval()
  createPendingJobInterval()
}

const toggleLogs = () => {
  enableDebugLogs = !enableDebugLogs
}

const initWindow = () => {
  if (typeof window !== 'undefined') {
    if (!window._artbot) window._artbot = {}
    window._artbot.getAllPendingJobsFromController = getAllPendingJobs
    window._artbot.togglePendingJobsControllerLogs = toggleLogs

    window.addEventListener('focus', function () {
      refreshOnFocus = true
      isAppCurrentlyActive = true
    })

    setInterval(() => {
      isAppCurrentlyActive = isAppActive()
    }, 10000)
  }
}

initWindow()
