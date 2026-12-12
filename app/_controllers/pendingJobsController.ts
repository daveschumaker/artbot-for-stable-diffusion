import { appInfoStore } from 'app/_store/appStore'
import { JobStatus } from '_types'
import { isAppActive } from 'app/_utils/appUtils'
import {
  checkCurrentJob,
  isSubmittingJob,
  sendJobToApi
} from 'app/_utils/imageCache'
import { sleep } from 'app/_utils/sleep'
import {
  MAX_CONCURRENT_JOBS_ANON,
  MAX_CONCURRENT_JOBS_USER,
  POLL_COMPLETED_JOBS_INTERVAL
} from '_constants'
import {
  getActivePendingJobs,
  getAllPendingJobs,
  pendingJobsRevision,
  refreshPendingJobFromDb
} from './pendingJobsCache'
import { failStaleRequestedJobs } from 'app/_utils/db'
import AppSettings from 'app/_data-models/AppSettings'
import { userInfoStore } from 'app/_store/userStore'

const MAX_JOBS = userInfoStore.state.loggedIn
  ? MAX_CONCURRENT_JOBS_USER
  : MAX_CONCURRENT_JOBS_ANON

let pendingJobs: any = []
let enableDebugLogs = false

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
  if (Date.now() - lastRecovery > 10000 && isAppActive()) {
    lastRecovery = Date.now()
    try {
      await failStaleRequestedJobs(isSubmittingJob)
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

export const checkMultiPendingJobs = async () => {
  if (
    typeof window === 'undefined' ||
    pendingJobs.length === 0 ||
    !isAppCurrentlyActive ||
    !isAppActive()
  ) {
    return
  }

  const processingOrQueued = getProcessingOrQueuedJobs(pendingJobs)
  const limitCheck = processingOrQueued.slice(-MAX_JOBS)

  for (const jobDetails of limitCheck) {
    try {
      await checkCurrentJob(jobDetails)
    } catch (error) {
      logDebug('Job check deferred', error)
      await refreshPendingJobFromDb(jobDetails.id, jobDetails.jobId)
    }
    await sleep(300)
  }
}

/** @public jobLifecycle.test.ts loads this module with require(). */
export const createImageJobs = async () => {
  if (typeof window === 'undefined' || pendingJobs.length === 0) {
    return
  }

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

  const processingOrQueued = getProcessingOrQueuedJobs(pendingJobs)
  logDebug(`createImageJobs / processingOrQueued:`, processingOrQueued)

  if (processingOrQueued.length < MAX_JOBS) {
    // Skip jobs an earlier, still-running pass is sending.
    const [jobOne, jobTwo] = pendingJobs.filter(
      (job: any) =>
        job.jobStatus === JobStatus.Waiting && !isSubmittingJob(job.id)
    )

    if (jobOne) {
      await sendJobToApi(jobOne)
    }

    if (jobTwo) {
      await sendJobToApi(jobTwo)
    }

    await fetchPendingImageJobs()
  }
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
    await checkMultiPendingJobs()
    await sleep(POLL_COMPLETED_JOBS_INTERVAL)
  }
}

export const initPendingJobService = () => {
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
      isAppCurrentlyActive = true
    })

    setInterval(() => {
      isAppCurrentlyActive = isAppActive()
    }, 10000)
  }
}

initWindow()
