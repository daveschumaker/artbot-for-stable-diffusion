import {
  generateBase64Thumbnail,
  isBase64UrlImage
} from 'app/_utils/imageUtils'
import { generationRequest, withGenerationDeadline } from './generationRequest'
import { blobToBase64 } from 'app/_utils/helperUtils'
import { isValidHttpUrl } from 'app/_utils/validationUtils'
import { trackEvent } from './telemetry'
import {
  FinishedImageResponse,
  FinishedImageResponseError,
  GeneratedImage,
  SingleImageSource
} from '_types'

let isCoolingOff = false

const apiCooldown = (timeoutMs: number = 15000) => {
  if (isCoolingOff) {
    return
  }

  isCoolingOff = true

  setTimeout(() => {
    isCoolingOff = false
  }, timeoutMs)
}

/** Downloads a generation's R2 image. Resolves to raw base64, or false. */
export const fetchImageFromUrl = async (imgUrl: string, timeoutMs?: number) => {
  if (!isValidHttpUrl(imgUrl)) return false
  try {
    const image = await withGenerationDeadline(async (signal) => {
      const response = await fetch(imgUrl, { signal })
      if (!response.ok) return false
      const base64 = (await blobToBase64(await response.blob())) as string
      if (!(await isBase64UrlImage(base64))) return false
      return base64.split(',')[1]
    }, timeoutMs)
    if (!image) return false
    trackEvent({ event: 'IMAGE_RECEIVED_FROM_API', data: {} })
    return image
  } catch {
    return false
  }
}

const unknownError = (): FinishedImageResponseError => ({
  success: false,
  status: 'UNKNOWN_ERROR',
  message: 'An error occurred while trying to process this image.'
})

async function readSingleImageSource(
  jobId: string
): Promise<SingleImageSource | FinishedImageResponseError> {
  if (isCoolingOff) {
    return {
      success: false,
      status: 'API_COOLDOWN',
      message: 'Temporarily throttling API calls'
    }
  }
  const { status, ok, data } = await generationRequest(`status/${jobId}`)
  if (status === 404) {
    apiCooldown(5000)
    return {
      success: false,
      status: 'NOT_FOUND',
      message:
        'Job has gone stale and has been removed from the Stable Horde backend. Retry?'
    }
  }
  if (status === 429 || data?.message === '2 per 1 minute') {
    apiCooldown(30000)
    return {
      success: false,
      status: 'WAITING_FOR_PENDING_REQUEST',
      message: 'Currently waiting for a pending request'
    }
  }
  if (!ok) return unknownError()
  const { generations, kudos, shared, faulted } = data
  if (faulted || (Array.isArray(generations) && generations.includes(null))) {
    return {
      success: false,
      status: 'WORKER_GENERATION_ERROR',
      message: 'Worker encountered an error while trying to generate this image'
    }
  }
  if (!Array.isArray(generations) || !generations.length) return unknownError()
  if (generations.some((image) => image.censored)) {
    return {
      success: false,
      status: 'JOB_CANCELED_CENSORED',
      message:
        'The worker was unable to generate an image for this request. Please try again.'
    }
  }
  return { generations, kudos, shared }
}

export const getFinishedImage = async (
  jobId: string,
  retrySource?: SingleImageSource
): Promise<FinishedImageResponse | FinishedImageResponseError> => {
  if (!jobId) {
    return { success: false, status: 'MISSING_JOBID', message: 'Missing JobID' }
  }
  try {
    const source = retrySource ?? (await readSingleImageSource(jobId))
    if ('status' in source) return source
    const { generations, kudos, shared } = source
    const images: GeneratedImage[] = []
    for (const image of generations) {
      const base64String = await fetchImageFromUrl(image.img)
      if (!base64String) continue
      images.push({
        base64String,
        thumbnail: await generateBase64Thumbnail(base64String, jobId),
        censored: image.censored,
        model: image.model,
        seed: image.seed,
        hordeImageId: image.id,
        worker_id: image.worker_id,
        worker_name: image.worker_name
      })
    }
    if (!images.length) {
      return {
        success: false,
        status: 'INVALID_IMAGE_FROM_API',
        message:
          'The image finished but could not be downloaded. Retrying sends a new request and may cost kudos.',
        // A finished request may disappear from the Horde before R2 recovers.
        retrySource: generations.every((image) => isValidHttpUrl(image.img))
          ? source
          : undefined
      }
    }
    return {
      success: true,
      jobId,
      canRate: !!shared,
      kudos: kudos / generations.length,
      generations: images
    }
  } catch {
    return unknownError()
  }
}
