import { createImage } from 'app/_api/createImage'
import { trackEvent } from 'app/_api/telemetry'
import { showErrorToast } from './notificationUtils'
import { SourceProcessing } from './promptUtils'
import { getBase64, inferMimeTypeFromBase64 } from './imageData'
import { summarizeSubmission } from './submissionPlan'
import AppSettings from 'app/_data-models/AppSettings'
import { isiOS, isSafariBrowser, downloadBlob } from './appUtils'
import { iterateCompletedJobs } from './db'
import ImageParamsForApi, {
  IApiParams,
  IArtBotImageDetails
} from 'app/_data-models/ImageParamsForApi'
import { CreateImageJob } from '_types'

export const getImageDimensions = (name: string = '', base64String: string) => {
  let fullString = base64String

  if (base64String.indexOf('data:') !== 0) {
    fullString = `data:${inferMimeTypeFromBase64(
      base64String
    )};base64,${base64String}`
  }

  return new Promise((resolve, reject) => {
    // Create a new Image object
    const image = new Image()

    // Set up the onload function, which fires after the image has been loaded
    image.onload = function () {
      console.log(`${name} dimensions:`)
      console.log(`image w x h:`, image.width, image.height)

      // Resolve the promise with an object containing the width and height
      resolve({ width: image.width, height: image.height })
    }

    // Set up the onerror function, which fires if there's an error loading the image
    image.onerror = function () {
      // Reject the promise if there's an error
      reject(new Error('Could not load image'))
    }

    // Set the source of the image to the base64 string
    image.src = fullString
  })
}

export const createNewImage = async (imageParams: CreateImageJob) => {
  const clonedParams = Object.assign({}, imageParams)
  /**
   * Max prompt length for hlky is roughly 75 tokens.
   * According to: https://beta.openai.com/tokenizer
   * "One token is generally 4 chars of text". I believe
   * Stable Horde silently trims lengthy prompts. I do it
   * here, too, just so someone can't send Shakespeare
   * novels inside a payload.
   */
  // clonedParams.prompt = imageParams.prompt.trim()
  // if (clonedParams?.prompt?.length > 1024) {
  //   console.log(
  //     `Warning: prompt length of ${clonedParams.prompt.length} is greater than 1024 chars. Prompt will be shortned.`
  //   )
  //   clonedParams.prompt = clonedParams.prompt.substring(0, 1024)
  // }

  if (
    isNaN(clonedParams.steps) ||
    clonedParams.steps > 500 ||
    clonedParams.steps < 1
  ) {
    clonedParams.steps = 20
  }

  if (
    isNaN(clonedParams.cfg_scale) ||
    clonedParams.cfg_scale > 32 ||
    clonedParams.cfg_scale < 1
  ) {
    clonedParams.cfg_scale = 32.0
  }

  try {
    // CreateImageJob.numImages is optional, IArtBotImageDetails.numImages is
    // required but never read by createImage.
    const data = await createImage(clonedParams as IArtBotImageDetails)
    const { jobId, success, message, status } = data

    if (success && jobId) {
      return {
        success: true,
        jobId
      }
    } else if (!success && status !== 'WAITING_FOR_PENDING_JOB') {
      if (clonedParams.source_image) {
        clonedParams.has_source_image = true
      }

      if (clonedParams.source_mask) {
        clonedParams.has_source_mask = true
      }

      if (clonedParams.source_image) {
        clonedParams.source_image = '[ true ]'
      }

      if (clonedParams.source_mask) {
        clonedParams.source_mask = '[ true ]'
      }

      if (clonedParams.maskData) {
        clonedParams.maskData = '[ true ]'
      }

      if (clonedParams.canvasData) {
        clonedParams.canvasData = '[ true ]'
      }

      if (clonedParams.canvasStore) {
        delete clonedParams.canvasStore
      }

      trackEvent({
        event: 'ERROR',
        action: 'UNABLE_TO_CREATE_IMAGE',
        context: 'imageUtils',
        data: {
          imageParams: clonedParams,
          status,
          message
        }
      })
      return {
        success: false,
        message,
        status
      }
    }
  } catch (err: any) {
    if (clonedParams.source_image) {
      clonedParams.has_source_image = true
    }

    if (clonedParams.source_mask) {
      clonedParams.has_source_mask = true
    }

    delete clonedParams.base64String
    delete clonedParams.source_image
    delete clonedParams.source_mask
    delete clonedParams.canvasStore

    trackEvent({
      event: 'ERROR',
      action: 'UNABLE_TO_CREATE_IMAGE',
      context: 'imageUtils',
      data: {
        imageParams: clonedParams,
        errorMessage: err.message
      }
    })
    return {
      success: false,
      message: 'Unable to create image.'
    }
  }
}

export const base64toBlobUrl = async (base64Data: string) => {
  const contentType = inferMimeTypeFromBase64(base64Data)
  const base64 = `data:${contentType};base64,${base64Data}`

  try {
    const response = await fetch(base64)
    const blob = await response.blob()
    return URL.createObjectURL(blob)
  } catch (error) {
    console.error('Error converting base64 to Blob URL:', error)
    return null
  }
}

// Resolves to null if the data can't be read as an image.
export const base64toBlob = async (
  base64Data: string
): Promise<Blob | null> => {
  try {
    const base64str = `data:${inferMimeTypeFromBase64(
      base64Data
    )};base64,${base64Data}`
    const base64Response = await fetch(base64str)
    const blob = await base64Response.blob()

    return blob
  } catch (err) {
    return null
  }
}

export const blobToClipboard = async (base64String: string) => {
  const toPNG = async () => {
    // Keep the import inside the promise passed to Safari's ClipboardItem.
    const [image, { initBlob }] = await Promise.all([
      base64toBlob(base64String),
      import('./blobUtils')
    ])

    if (!image) {
      throw new Error('Unable to read the image')
    }

    initBlob()
    return await image.toPNG()
  }

  if (isiOS() || isSafariBrowser()) {
    // Safari needs the clipboard write to start straight away, so it gets a
    // promise of the image rather than the image.
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'image/png': toPNG()
        })
      ])

      return true
    } catch (err) {
      return false
    }
  } else {
    try {
      // Only PNGs can be copied to the clipboard
      const newBlob = await toPNG()
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': newBlob })
      ])
      return true
    } catch (err) {
      return false
    }
  }
}

const DOWNLOAD_FORMATS = {
  jpg: { mimeType: 'image/jpeg', convert: (blob: Blob) => blob.toJPEG() },
  png: { mimeType: 'image/png', convert: (blob: Blob) => blob.toPNG() },
  webp: { mimeType: 'image/webp', convert: (blob: Blob) => blob.toWebP() }
}

type DownloadFormat = keyof typeof DOWNLOAD_FORMATS

// Anything other than the formats in settings falls back to the default.
const getDownloadFormat = (): DownloadFormat => {
  const saved = AppSettings.get('imageDownloadFormat')
  return saved in DOWNLOAD_FORMATS ? saved : 'jpg'
}

// Resolves to null if the image can't be read or converted.
const toDownloadBlob = async (
  base64String: string,
  format: DownloadFormat
): Promise<Blob | null> => {
  const input = await base64toBlob(base64String)

  if (!input) {
    return null
  }

  // Always go through the converter, even when the image is already in this
  // format: it also repairs prompts that earlier versions encoded twice.
  // Blobs from base64toBlob are typed by their content, so this is reliable.
  const sameFormat = input.type === DOWNLOAD_FORMATS[format].mimeType

  try {
    const { initBlob } = await import('./blobUtils')
    initBlob()
    return await DOWNLOAD_FORMATS[format].convert(input)
  } catch (err) {
    console.log(`Error converting image to ${format}`, err)
    // The stored image is still a valid download, just without the repair.
    return sameFormat ? input : null
  }
}
export const downloadImages = async ({
  imageArray = [],
  offset = 0,
  limit = 0,
  sort = '',
  callback = () => {},
  signal,
  writable
}: any) => {
  const { downloadZip } = await import('client-zip')
  const fileDetails: any = []
  let included = 0,
    skipped = 0
  const checkCancelled = () => {
    if (signal?.aborted)
      throw new DOMException('Image ZIP cancelled', 'AbortError')
  }
  const rows =
    offset >= 0 && limit > 0
      ? iterateCompletedJobs({ offset, limit, sort })
      : imageArray
  async function* entries() {
    let currentIndex = offset
    for await (const image of rows) {
      checkCancelled()
      const imageId = currentIndex++

      if (!image || !image.base64String) {
        skipped++
        callback({ currentIndex: imageId, included, skipped })
        continue
      }

      const fileType = getDownloadFormat()
      let filename = `image_${imageId}.${fileType}`

      if (image.prompt) {
        filename =
          image.id +
          '_' +
          image.prompt
            .replace(/[^a-z0-9]/gi, '_')
            .toLowerCase()
            .slice(0, 125) +
          `_${imageId}.${fileType}`
      }

      const imageData: {
        name: string
        date: Date
        prompt: string
        negative_prompt: string
        sampler: string
        model: string
        loras: unknown
        height: number
        width: number
        steps: number
        cfg_scale: number
        seed: string
        denoising_strength?: number
      } = {
        name: filename,
        date: new Date(image.timestamp),
        prompt: image.prompt,
        negative_prompt: image.negative,
        sampler: image.sampler,
        model: image.models
          ? image.models[0]
          : image.model || 'stable_diffusion',
        loras: image.loras,
        height: image.height,
        width: image.width,
        steps: Number(image.steps),
        cfg_scale: Number(image.cfg_scale),
        seed: image.seed
      }

      if (
        image.img2img ||
        image.source_processing === SourceProcessing.Img2Img
      ) {
        imageData.denoising_strength = image.denoising_strength
      }

      let newBlob: Blob | null | undefined
      try {
        newBlob = await toDownloadBlob(image.base64String, fileType)
      } catch (error) {
        checkCancelled()
        skipped++
        callback({ currentIndex: imageId, included, skipped })
        continue
      }
      checkCancelled()
      if (!newBlob) {
        skipped++
        callback({ currentIndex: imageId, included, skipped })
        continue
      }

      fileDetails.push(imageData)
      included++
      callback({ currentIndex: imageId, included, skipped })
      yield {
        name: filename,
        lastModified: new Date(image.timestamp),
        input: newBlob
      }
    }

    if (!included)
      throw new Error('No image files could be included in this ZIP.')
    yield {
      name: '_image_details.json',
      lastModified: new Date(),
      input: JSON.stringify(fileDetails, null, 2)
    }
  }

  const date = new Date()
  const dateString = date.toISOString().substring(0, 19).replace('T', '-')
  let zipFilename = `artbot-image-export-${dateString}.zip`

  if (offset >= 0 && limit > 0) {
    zipFilename = `artbot-image-export-${offset}-to-${
      offset + limit
    }-${dateString}.zip`
  }

  const stream = downloadZip(entries()).body!
  if (writable) await stream.pipeTo(writable, { signal })
  else {
    // Unsupported file destinations still need one final ZIP Blob, but no
    // longer retain the source batch and every converted image alongside it.
    const readable = signal
      ? stream.pipeThrough(new TransformStream(), { signal })
      : stream
    const blob = await new Response(readable).blob()
    checkCancelled()
    downloadBlob(blob, zipFilename)
  }
  callback({ done: true, included, skipped })
  return { included, skipped }
}

// Resolves to false, after telling the user, if the image can't be downloaded.
export const downloadFile = async (image: any) => {
  const fileType = getDownloadFormat()
  const blob = await toDownloadBlob(image.base64String, fileType)

  if (!blob) {
    showErrorToast({ message: 'Unable to download this image.' })
    return false
  }

  const { saveAs } = (await import('file-saver')).default
  const filename =
    image.prompt
      .replace(/[^a-z0-9]/gi, '_')
      .toLowerCase()
      .slice(0, 124) + `.${fileType}`

  saveAs(blob, filename)
  return true
}

export const countImagesToGenerate = (
  input: Parameters<typeof summarizeSubmission>[0]
) => summarizeSubmission(input).images

// Use the browser decoder instead of shipping Node's Buffer polyfill.
const thumbnailBytes = (base64: string) => {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(base64)

  const decoded = atob(base64)
  const bytes = new Uint8Array(decoded.length)
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i)
  return bytes
}

export const generateBase64Thumbnail = async (
  base64: string,
  jobId: string,
  maxWidth: number = 320,
  maxHeight: number = 768,
  quality: number = 0.9
) => {
  let fullDataString: any
  let file: File

  try {
    file = new File([thumbnailBytes(base64)], `${jobId}.webp`, {
      type: 'image/webp'
    })
  } catch (err) {
    console.log('Unable to decode thumbnail source', err)
    return
  }

  const { readAndCompressImage } = await import('browser-image-resizer')

  let resizedImage: any
  try {
    resizedImage = await readAndCompressImage(file, {
      maxHeight,
      maxWidth,
      quality
    })
  } catch (err) {
    console.log(`readAndCompressImage`, err)
    return
  }

  if (resizedImage) {
    fullDataString = await getBase64(resizedImage)
  }

  if (!fullDataString) {
    return
  }

  const [, imgBase64String] = fullDataString.split(';base64,')
  return imgBase64String
}

export const isBase64UrlImage = async (base64String: string) => {
  let image = new Image()
  image.src = base64String
  return await new Promise((resolve) => {
    image.onload = function () {
      if (image.height === 0 || image.width === 0) {
        resolve(false)
        return
      }
      resolve(true)
    }
    image.onerror = () => {
      resolve(false)
    }
  })
}

export const cleanDataForApiRequestDisplay = (imageDetails: any) => {
  // The ImageParamsForApi constructor returns an IApiParams object. Fields are
  // deleted below for display, so treat everything as optional.
  const params: Partial<Omit<IApiParams, 'params'>> & {
    params: Partial<IApiParams['params']>
  } = new ImageParamsForApi(imageDetails) as unknown as IApiParams

  if (params.source_image) {
    params.source_image = '[true]'
  }

  if (params.source_mask) {
    params.source_mask = '[true]'
  }

  delete params.nsfw
  delete params.censor_nsfw
  delete params.trusted_workers
  delete params.shared
  delete params.slow_workers
  delete params.r2
  delete params.dry_run

  /*** Remove these as they are the default options ***/
  if (params.params.post_processing?.length === 0) {
    delete params.params.post_processing
  }

  if (params.params.clip_skip === 1) {
    delete params.params.clip_skip
  }

  if (params.params.n === 1) {
    delete params.params.n
  }

  if (!params.params.tiling) {
    delete params.params.tiling
  }

  if (params.replacement_filter) {
    delete params.replacement_filter
  }

  if (!params.params.return_control_map) {
    delete params.params.return_control_map
  }

  if (!params.params.image_is_control) {
    delete params.params.image_is_control
  }

  console.log(params)

  return params
}
