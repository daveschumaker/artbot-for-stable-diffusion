import { appInfoStore, setUnsupportedBrowser } from 'app/_store/appStore'
import { JobStatus, type CreateImageJob } from '_types'
import { isAppActive } from 'app/_utils/appUtils'
import { isSubmittingJob } from 'app/_utils/batchSubmissionOwner'
import { sleep } from 'app/_utils/sleep'
import AppSettings from 'app/_data-models/AppSettings'
import {
  getActivePendingJobs,
  initLoadPendingJobsFromDb,
  reconcilePendingJobs,
  recoverPendingSubmissions,
  getAllPendingJobs,
  pendingJobsRevision,
  refreshPendingJobFromDb
} from './pendingJobsCache'
import { startPendingScheduler } from './pendingJobsScheduler'
import { watchPendingCommits } from './pendingJobsSync'

const polling = new Set<number>()
let enableDebugLogs = false

function logDebug(message: string, error?: unknown) {
  if (enableDebugLogs) console.debug('pendingJobsController:', message, error)
}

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

let revision = -1
let waiting: CreateImageJob[] = []
let processing: CreateImageJob[] = []

function activeJobs() {
  if (revision !== pendingJobsRevision()) {
    const jobs = getActivePendingJobs() as CreateImageJob[]
    waiting = jobs.filter((job) => job.jobStatus === JobStatus.Waiting)
    processing = jobs.filter(
      (job) =>
        job.jobStatus === JobStatus.Queued ||
        job.jobStatus === JobStatus.Processing
    )
    revision = pendingJobsRevision()
  }
  return { waiting, processing }
}

export async function recoverClaims() {
  await recoverPendingSubmissions(isSubmittingJob)
  // Another tab may already have committed a recovered Horde ID.
  for (const job of getAllPendingJobs(JobStatus.Requested))
    await refreshPendingJobFromDb(job.id, job.jobId)
}

export const checkMultiPendingJobs = async (background = false) => {
  if (
    typeof window === 'undefined' ||
    !isAppActive() ||
    !activeJobs().processing.length
  )
    return
  const worker = handlers ?? (await loadHandlers())
  if (!worker || !isAppActive()) return

  // The submission cap can shrink while work is running. Keep polling every
  // accepted request, spacing starts but never waiting on another download.
  const checks: Promise<void>[] = []
  for (const job of activeJobs().processing) {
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

export const createImageJobs = async () => {
  if (typeof window === 'undefined' || !activeJobs().waiting.length) return
  const worker = handlers ?? (await loadHandlers())
  if (!worker || !isAppActive() || AppSettings.get('pauseJobQueue')) return
  if (appInfoStore.state.storageQuotaLimit) {
    logDebug('Storage quota is full')
    return
  }

  const { waiting, processing } = activeJobs()
  const slots = AppSettings.get('maxConcurrency') - processing.length
  if (slots < 1) return
  const ready = waiting.filter((job) => !isSubmittingJob(job.id))
  for (const job of ready.slice(0, Math.min(2, slots)))
    await worker.sendJobToApi(job)
}

export async function initPendingJobService(signal: AbortSignal) {
  // Subscribe before the snapshot so writes during startup reach this tab.
  watchPendingCommits()
  let retryStartup = false
  try {
    await initLoadPendingJobsFromDb()
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes(
        'A mutation operation was attempted on a database that did not allow mutations'
      )
    )
      setUnsupportedBrowser(true)
    logDebug('Initial queue read deferred', error)
    retryStartup = true
  }
  if (signal.aborted) return
  const stop = startPendingScheduler(
    {
      work() {
        const { waiting, processing } = activeJobs()
        return {
          waiting: waiting.length > 0,
          processing: processing.length > 0
        }
      },
      submit: createImageJobs,
      poll: () => checkMultiPendingJobs(true),
      recover: recoverClaims,
      reconcile: reconcilePendingJobs,
      onError: (error) => logDebug('Queue work deferred', error)
    },
    retryStartup
  )
  signal.addEventListener('abort', stop, { once: true })
}

if (typeof window !== 'undefined') {
  if (!window._artbot) window._artbot = {}
  window._artbot.getAllPendingJobsFromController = getAllPendingJobs
  window._artbot.togglePendingJobsControllerLogs = () => {
    enableDebugLogs = !enableDebugLogs
  }
}
