import { base64toBlob } from './imageUtils'

interface MetadataJob {
  prompt?: string
  negative?: string
  steps?: number
  sampler?: string
  cfg_scale?: number
  width?: number
  height?: number
  models?: string[] | string
}

/** The A1111-style parameters text written into a saved image's EXIF data. */
export const promptMetadataText = (job: MetadataJob, seed: string) =>
  `${job.prompt}\n` +
  (job.negative ? `Negative prompt: ${job.negative}\n` : ``) +
  `Steps: ${job.steps}, Sampler: ${job.sampler}, CFG scale: ${job.cfg_scale}, Seed: ${seed}` +
  `, Size: ${job.width}x${job.height}, model: ${job.models}`

// Resolves to null if the prompt can't be written into the image. The image is
// still worth saving without it.
export const withPromptMetadata = async (
  base64String: string,
  metaData: string
) => {
  try {
    const [blob, { initBlob, blobToBase64 }] = await Promise.all([
      base64toBlob(base64String),
      import('./blobUtils')
    ])

    if (!blob) {
      return null
    }

    initBlob()
    const stamped = await blob.addOrUpdateExifData(metaData)
    return (await blobToBase64(stamped)).split(',')[1]
  } catch (err) {
    console.log('Unable to write the prompt into the image:', err)
    return null
  }
}
