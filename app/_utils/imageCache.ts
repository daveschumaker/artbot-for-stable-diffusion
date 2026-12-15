import { userInfoStore } from 'app/_store/userStore'
import { db } from 'app/_db/dexie'
import { checkImageStatus } from 'app/_api/checkImageStatus'
import { getFinishedImage } from 'app/_api/getFinishedImage'
import { trackEvent, trackGaEvent } from 'app/_api/telemetry'
import {
  appInfoStore,
  setNewImageReady,
  setShowImageReadyToast,
  setStorageQuotaLimit
} from 'app/_store/appStore'
import {
  CheckImage,
  CreateImageJob,
  FinishedImageResponse,
  FinishedImageResponseError,
  JobStatus
} from '_types'
import type { BatchClaim } from './batchAcknowledgements'
import {
  acknowledgeBatch,
  claimPendingJobForSubmission,
  rejectBatchSubmission
} from 'app/_db/batchTransactions'
import {
  addCompletedJobToDexie,
  addImageToDexie,
  deletePendingJobFromDb,
  getImageDetails,
  updateAllPendingJobs
} from './db'
import { createNewImage } from './imageUtils'
import { CREATE_NEW_JOB_INTERVAL } from '_constants'
import { isAppActive, logError, uuidv4 } from './appUtils'
import { logToConsole } from './debugTools'
import {
  deletePendingJob,
  setPendingJob,
  refreshPendingJobFromDb,
  failWaitingSiblingsInCache,
  updatePendingJobId,
  updatePendingJobV2
} from 'app/_controllers/pendingJobsCache'
import { promptMetadataText, withPromptMetadata } from './promptMetadata'
import { isBatchRequest } from './batchRequests'
import {
  submissionLockName,
  submittingJobIds,
  withBatchSubmission
} from './batchSubmissionOwner'
import { checkBatchJob } from './batchJobs'

// Dynamically change fetch interval
// (e.g., in cases where there are too many parallel requests)
let submissionDelay = CREATE_NEW_JOB_INTERVAL
let nextSubmissionAt = 0

const checkImageJob = async (jobId: string): Promise<CheckImage> => {
  if (!jobId || !jobId?.trim()) {
    return {
      success: false,
      status: 'Invalid jobId'
    }
  }

  try {
    const data: CheckImage = await checkImageStatus(jobId)
    const { success, status = '' } = data

    if (status === 'NOT_FOUND') {
      deletePendingJob(jobId)
      await deletePendingJobFromDb(jobId)
      return {
        success: false,
        status: 'NOT_FOUND'
      }
    } else if (!success) {
      return {
        success: false,
        status
      }
    }

    return {
      jobId,
      ...data
    }
  } catch (err) {
    return {
      success: false,
      status: 'SOME_ERROR'
    }
  }
}

export { isSubmittingJob } from './batchSubmissionOwner'
// Share the scheduler's lazy entry point with cancellation and recovery.
// Each path needs the same image validation, metadata and thumbnail code.
export { downloadBatch } from './batchDownloads'

/**
 * Claims a waiting job and sends it to the Horde. A job this tab is already
 * claiming or sending is skipped, so overlapping passes of the job loop don't
 * pile up claims, for example behind a long database export.
 */
export const sendJobToApi = async (imageParams: CreateImageJob) => {
  if (
    !imageParams ||
    Date.now() < nextSubmissionAt ||
    submittingJobIds.has(imageParams.id)
  ) {
    return
  }

  submittingJobIds.add(imageParams.id)
  try {
    if (isBatchRequest(imageParams)) {
      return await withBatchSubmission(
        submissionLockName(db.name, imageParams),
        () => submitJob(imageParams)
      )
    }
    return await submitJob(imageParams)
  } finally {
    submittingJobIds.delete(imageParams.id)
  }
}

const submitJob = async (imageParams: CreateImageJob) => {
  const library = db.name
  let submission: BatchClaim | undefined
  const rejectBatch = async (failure?: {
    message: string
    failSiblings: boolean
  }) => {
    if (!submission || library !== db.name) return
    const affected = await rejectBatchSubmission(library, submission, failure)
    if (db.name === library) {
      await Promise.all(
        (affected.length ? affected : [submission]).map((row) =>
          refreshPendingJobFromDb(row.id, row.jobId)
        )
      )
    }
  }
  try {
    const claimed = await claimPendingJobForSubmission(
      imageParams.id,
      imageParams.jobId
    )
    if (!claimed) {
      // Another tab has it, or it was deleted. Refresh only this job.
      await refreshPendingJobFromDb(imageParams.id, imageParams.jobId)
      return
    }
    submission = claimed
    imageParams = claimed
    setPendingJob(imageParams)

    const data = await createNewImage(imageParams)
    const { success, jobId, status, message = '' } = data || {}

    const rateLimited = !success && status === 'MAX_REQUEST_LIMIT'
    if (rateLimited || (!success && !jobId && !status)) {
      if (rateLimited) {
        submissionDelay = Math.min(60000, submissionDelay * 2)
        nextSubmissionAt = Date.now() + submissionDelay
      }
      if (isBatchRequest(imageParams)) {
        await rejectBatch()
      } else {
        imageParams.jobStatus = JobStatus.Waiting
        updatePendingJobV2(imageParams)
      }
      return
    }

    // Success! jobId has changed.
    if (success && jobId) {
      if (Date.now() >= nextSubmissionAt)
        submissionDelay = CREATE_NEW_JOB_INTERVAL

      if (isBatchRequest(imageParams)) {
        // From this point on only local recovery or polling may be retried.
        try {
          const job = await acknowledgeBatch(library, claimed, jobId)
          if (job) {
            if (job.id === claimed.id)
              updatePendingJobId(imageParams.jobId, jobId)
            else await refreshPendingJobFromDb(claimed.id, claimed.jobId)
            setPendingJob(job)
            await checkBatchJob(job)
          }
        } catch (error) {
          console.warn(
            'Accepted batch deferred until the library is writable',
            error
          )
          await refreshPendingJobFromDb(claimed.id, claimed.jobId)
        }
        return { success: true }
      }

      // This replaces ArtBot generated jobId with jobId from API.
      updatePendingJobId(imageParams.jobId, jobId)

      // Overwrite params on success.
      imageParams.jobId = jobId
      imageParams.timestamp = Date.now()
      imageParams.jobStatus = JobStatus.Queued

      updatePendingJobV2(imageParams)

      const jobDetailsFromApi = (await checkImageJob(jobId)) || {}

      if (typeof jobDetailsFromApi?.success === 'undefined') {
        imageParams.jobStatus = JobStatus.Waiting
        imageParams.is_possible = jobDetailsFromApi.is_possible

        updatePendingJobV2(imageParams)
        return {
          success: false,
          message: 'Unable to send request...'
        }
      }

      const {
        success: detailsSuccess,
        wait_time = 0,
        queue_position,
        message
      } = jobDetailsFromApi

      if (detailsSuccess) {
        if (!imageParams.initWaitTime) {
          imageParams.initWaitTime = wait_time
        } else if (wait_time > imageParams.initWaitTime) {
          imageParams.initWaitTime = wait_time
        }

        imageParams.timestamp = Date.now()
        imageParams.wait_time = wait_time
        imageParams.queue_position = queue_position
      }

      updatePendingJobV2(
        Object.assign({}, imageParams, {
          queue_position: imageParams.queue_position,
          wait_time: imageParams.wait_time || 0
        })
      )

      return {
        success: true,
        message
      }
    } else {
      const skipSetErrorOnAll =
        status === 'UNKNOWN_ERROR' ||
        status === 'QUESTIONABLE_PROMPT_ERROR' ||
        status === 'INVALID_IMAGE_FROM_API'
      if (isBatchRequest(imageParams)) {
        await rejectBatch({ message, failSiblings: !skipSetErrorOnAll })
      } else {
        updatePendingJobV2(
          Object.assign({}, imageParams, {
            jobStatus: JobStatus.Error,
            errorMessage: message
          })
        )

        if (imageParams.parentJobId && !skipSetErrorOnAll) {
          await updateAllPendingJobs(imageParams.parentJobId, {
            jobStatus: JobStatus.Error,
            errorMessage: message
          })

          failWaitingSiblingsInCache(imageParams.parentJobId, message)
        }
      }

      if (imageParams.source_image) {
        imageParams.has_source_image = true
      }

      delete imageParams.base64String
      delete imageParams.source_image
      delete imageParams.canvasStore
      trackEvent({
        event: 'ERROR',
        action: 'UNABLE_TO_SEND_IMAGE_REQUEST',
        data: {
          status,
          imageParams: { ...imageParams },
          messageFromApi: message
        }
      })

      return {
        success: false,
        status: status || 'UNABLE_TO_SEND_IMAGE_REQUEST',
        message
      }
    }
  } catch (err) {
    if (isBatchRequest(imageParams)) {
      await rejectBatch({
        message: 'An unknown error occurred...',
        failSiblings: true
      })
    } else {
      updatePendingJobV2(
        Object.assign({}, imageParams, {
          jobStatus: JobStatus.Error,
          errorMessage: 'An unknown error occurred...'
        })
      )

      if (imageParams.parentJobId) {
        await updateAllPendingJobs(imageParams.parentJobId, {
          jobStatus: JobStatus.Error,
          errorMessage: 'An unknown error occurred...'
        })
        failWaitingSiblingsInCache(
          imageParams.parentJobId,
          'An unknown error occurred...'
        )
      }
    }

    console.log(`Error: Unable to send job to API`)
    console.log(err)

    if (imageParams.source_image) {
      imageParams.has_source_image = true
    }

    if (imageParams.source_mask) {
      imageParams.has_source_mask = true
    }

    delete imageParams.base64String
    delete imageParams.source_image
    delete imageParams.source_mask
    delete imageParams.canvasStore
    trackEvent({
      event: 'ERROR',
      action: 'SEND_TO_API_ERROR',
      data: {
        imageParams: { ...imageParams },
        errMessage: (err as Error | undefined)?.message || ''
      }
    })

    return {
      success: false,
      status: 'UNABLE_TO_SEND_IMAGE_REQUEST'
    }
  }
}

const getImage = async (jobId: string) => {
  if (!jobId || !jobId?.trim()) {
    return {
      success: false,
      status: 'Invalid id',
      message: ''
    }
  }

  const data = await getFinishedImage(jobId)
  return data
}

const addCompletedJobToDb = async ({
  jobDetails
}: {
  jobDetails: any
  errorCount?: number
}) => {
  // Catch a potential race condition where the same jobId can be added twice.
  // This might happen when multiple tabs are open.
  try {
    const clonedJobDetails = Object.assign({}, jobDetails)

    getImageDetails.delete(jobDetails.jobId) // Bust memo cache
    const jobExists = await getImageDetails(jobDetails.jobId)

    if (jobExists) {
      return { success: true }
    }

    delete clonedJobDetails.id
    await addCompletedJobToDexie({
      ...clonedJobDetails,
      jobStatus: JobStatus.Done
    })
    getImageDetails.delete(jobDetails.jobId) // Bust memo cache... again.

    logToConsole({
      data: jobDetails,
      name: 'imageCache.addCompletedJobToDb.success',
      debugKey: 'ADD_COMPLETED_JOB_TO_DB'
    })

    return { success: true }
  } catch (err: any) {
    logToConsole({
      data: err,
      name: 'imageCache.addCompletedJobToDb.error',
      debugKey: 'ADD_COMPLETED_JOB_TO_DB'
    })

    // Storage is full.
    if (err.name === 'QuotaExceededError') {
      logError({
        path: window.location.href,
        errorMessage: [
          'imageCache.checkCurrentJob.errorCountExceeded',
          'QuotaExceededError: Unable to add completed item to db'
        ].join('\n'),
        errorInfo: err?.message,
        errorType: 'client-side',
        username: userInfoStore.state.username
      })

      setStorageQuotaLimit(true)
      return { success: false }
    }

    logError({
      path: window.location.href,
      errorMessage: [
        'imageCache.checkCurrentJob',
        'Unable to add completed item to db'
      ].join('\n'),
      errorInfo: err?.message,
      errorType: 'client-side',
      username: userInfoStore.state.username
    })

    return {
      success: false
    }
  }
}

// When each finished job's image first failed to download, by Horde job id.
const imageDownloadFailures = new Map<string, number>()
// How long to keep retrying a finished image that won't download.
const IMAGE_DOWNLOAD_RETRY_MS = 2 * 60 * 1000

export const checkCurrentJob = async (imageDetails: any) => {
  let jobDetails: any = Object.assign({}, imageDetails)

  if (!isAppActive()) {
    return
  }

  // Batched requests return several images under one Horde id. Each image is
  // saved under its own id there; everything below assumes one image per job.
  if (isBatchRequest(imageDetails)) {
    return checkBatchJob(imageDetails)
  }

  const { jobId } = imageDetails

  if (!jobId) {
    return
  }

  const checkJobResult = await checkImageJob(jobId)

  if (appInfoStore.state.storageQuotaLimit) {
    // Keep the acknowledged Horde job queued for saving after space is freed.
    // Marking it failed would route Retry through a new paid submission.
    return { success: false }
  }

  if (!jobDetails.jobStatus) {
    jobDetails.jobStatus = JobStatus.Waiting
  }

  if (!jobDetails.initWaitTime) {
    jobDetails.initWaitTime = checkJobResult.wait_time
  } else if (
    jobDetails.wait_time &&
    jobDetails.wait_time > jobDetails.initWaitTime
  ) {
    jobDetails.initWaitTime = checkJobResult.wait_time
  }

  if (checkJobResult?.processing === 1) {
    jobDetails.jobStatus = JobStatus.Processing
    jobDetails.wait_time = checkJobResult.wait_time
  } else if (checkJobResult?.waiting === 1) {
    jobDetails.jobStatus = JobStatus.Queued
    jobDetails.wait_time = checkJobResult.wait_time
    jobDetails.queue_position = checkJobResult.queue_position
  }

  jobDetails.is_possible = checkJobResult.is_possible

  updatePendingJobV2(Object.assign({}, jobDetails))

  let imgDetailsFromApi: FinishedImageResponse | FinishedImageResponseError
  if ('status' in checkJobResult && checkJobResult.status === 'NOT_FOUND') {
    const jobTimestamp = imageDetails.timestamp / 1000
    const currentTimestamp = Date.now() / 1000

    // Time in seconds. This handles any sort of initial request delay.
    if (currentTimestamp - jobTimestamp > 60) {
      updatePendingJobV2(
        Object.assign({}, jobDetails, {
          jobStatus: JobStatus.Error,
          errorMessage:
            'Job has gone stale and has been removed from the Stable Horde backend. Retry?'
        })
      )

      return {
        success: false,
        status: 'NOT_FOUND'
      }
    }

    return {
      success: false,
      status: 'NOT_FOUND'
    }
  }

  if (checkJobResult?.done) {
    imgDetailsFromApi = await getImage(jobId)

    if (
      'status' in imgDetailsFromApi &&
      imgDetailsFromApi.status === 'JOB_CANCELED_CENSORED'
    ) {
      const jobTimestamp = jobDetails?.timestamp / 1000 || 0
      const currentTimestamp = Date.now() / 1000

      if (currentTimestamp - jobTimestamp > 60) {
        updatePendingJobV2(
          Object.assign({}, jobDetails, {
            jobStatus: JobStatus.Error,
            errorStatus: imgDetailsFromApi.status,
            errorMessage:
              'The GPU worker was unable to complete this request. Try again? (Error code: X)'
          })
        )
      }

      return {
        success: false,
        status: 'NOT_FOUND'
      }
    }

    if (
      'status' in imgDetailsFromApi &&
      imgDetailsFromApi.status === 'WORKER_GENERATION_ERROR'
    ) {
      const jobTimestamp = jobDetails?.timestamp / 1000 || 0
      const currentTimestamp = Date.now() / 1000

      if (currentTimestamp - jobTimestamp > 60) {
        updatePendingJobV2(
          Object.assign({}, jobDetails, {
            jobStatus: JobStatus.Error,
            errorMessage:
              'The worker GPU processing this request encountered an error. Retry?'
          })
        )
      }

      return {
        success: false,
        status: 'NOT_FOUND'
      }
    }

    if (
      'status' in imgDetailsFromApi &&
      imgDetailsFromApi.status === 'INVALID_IMAGE_FROM_API'
    ) {
      // The image is finished on the Horde, but no copy could be downloaded.
      // That's usually a network blip, so keep polling for a while before
      // giving up. Retrying from scratch would spend the user's kudos again.
      const firstFailure = imageDownloadFailures.get(jobId) ?? Date.now()
      imageDownloadFailures.set(jobId, firstFailure)

      if (Date.now() - firstFailure < IMAGE_DOWNLOAD_RETRY_MS) {
        return {
          success: false,
          status: 'IMAGE_DOWNLOAD_RETRY'
        }
      }

      imageDownloadFailures.delete(jobId)
      updatePendingJobV2(
        Object.assign({}, imageDetails, {
          jobStatus: JobStatus.Error,
          errorMessage: imgDetailsFromApi.message
        })
      )

      return {
        success: false,
        status: 'INVALID_IMAGE_FROM_API'
      }
    }

    imageDownloadFailures.delete(jobId)

    if (
      imageDetails &&
      imgDetailsFromApi.success &&
      'generations' in imgDetailsFromApi
    ) {
      imageDetails.done = true
      imageDetails.jobStatus = JobStatus.Done
      imageDetails.kudos = imgDetailsFromApi.kudos
      imageDetails.timestamp = Date.now()

      const job = {
        ...imageDetails,
        ...imgDetailsFromApi
      }

      let sdxlCompanionJob
      for (const idx in imgDetailsFromApi.generations) {
        const image = imgDetailsFromApi.generations[idx]
        if ('base64String' in image && image.base64String) {
          // Insert exif information in the image
          const metaData = promptMetadataText(job, image.seed)
          const stamped = await withPromptMetadata(image.base64String, metaData)
          if (stamped) {
            image.base64String = stamped
          }

          const jobWithImageDetails = {
            ...job,
            ...image
          }

          // Handle SDXL_beta
          if (Number(idx) === 0 && imgDetailsFromApi.generations.length > 1) {
            sdxlCompanionJob = uuidv4()
          } else if (Number(idx) > 0) {
            // TODO: For now, this is for SDXL_beta logic, which returns an additional image
            addImageToDexie({
              jobId,
              base64String: image.base64String,
              hordeImageId: image.hordeImageId,
              type: 'ab-test'
            })

            // SDXL_beta / store second image as a new discrete job
            await addCompletedJobToDb({
              jobDetails: Object.assign({}, jobWithImageDetails, {
                jobId: sdxlCompanionJob
              })
            })

            return
          }

          if (sdxlCompanionJob) {
            jobWithImageDetails.sdxlCompanionJob = sdxlCompanionJob
          }

          const result = await addCompletedJobToDb({
            jobDetails: jobWithImageDetails
          })

          if (!result.success) return { success: false }
          if (result.success) {
            updatePendingJobV2(
              Object.assign({}, jobWithImageDetails, {
                timestamp: Date.now(),
                jobStatus: JobStatus.Done
              })
            )

            logToConsole({
              data: jobWithImageDetails,
              name: 'imageCache.checkCurrentJob.updatePendingJobAfterComplete.success',
              debugKey: 'ADD_COMPLETED_JOB_TO_DB'
            })
          }
        }
      }

      setNewImageReady(imageDetails.jobId)
      setShowImageReadyToast(true)
      trackGaEvent({
        action: 'img_received_from_api',
        params: {
          height: imageDetails.height,
          width: imageDetails.width,
          waitTime: imageDetails.jobTimestamp
            ? (
                Math.floor(Date.now() - imageDetails.jobTimestamp) / 1000
              ).toFixed(0)
            : 0
        }
      })
      return {
        success: true,
        jobId,
        newImage: true
      }
    }
  }

  return {
    newImage: false
  }
}
