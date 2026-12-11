import { MAX_IMAGES_PER_JOB } from '_constants'
import CreateImageRequest from 'app/_data-models/CreateImageRequest'
import { uuidv4 } from './appUtils'
import { getModelVersion } from './modelUtils'
import { modelStore } from 'app/_store/modelStore'
import { SourceProcessing } from './promptUtils'
import { setPendingJob } from 'app/_controllers/pendingJobsCache'
import AppSettings from 'app/_data-models/AppSettings'
import { addPendingJobToDexie } from './db'
import { needsPerImageRequests, splitIntoRequests } from './batchRequests'

const BATCH_FIELDS = [
  'batchSize',
  'batchSavedIds',
  'batchFailures',
  'batchKudosAssigned',
  'batchCancelStatus',
  'batchFinished',
  'batchProcessing',
  'batchWaiting',
  'batchIndex',
  'hordeRequestId'
]

const batchingEnabled = () => AppSettings.get('batchImageRequests') === true

const modelTriggerCount = (model: string) =>
  modelStore?.state?.modelDetails?.[model]?.trigger?.length ?? 0

/**
 * Queues `numImages` images of one fully resolved request as batched rows:
 * one pending row per Horde request of up to 20 images.
 */
const addBatchedPendingJobs = async (
  imageParams: CreateImageRequest,
  numImages: number
) => {
  for (const batchSize of splitIntoRequests(numImages)) {
    await addPendingJobToDexieDb({ ...imageParams, batchSize })
  }
}

const addPendingJobToDexieDb = async (imageParams: CreateImageRequest) => {
  // Create a temporary uuid for easier lookups.
  // Will be replaced later when job is accepted
  // by API
  imageParams.jobId = uuidv4()

  try {
    const imageId = await addPendingJobToDexie(imageParams)
    setPendingJob(Object.assign({}, imageParams, { id: imageId }))
    return {
      success: true
    }
  } catch (err) {
    console.log(`Error: Unable to add pending job.`)
    console.log(err)

    return {
      success: false
    }
  }
}

const cloneImageParams = async (imageParams: CreateImageRequest) => {
  const clonedParams = Object.assign({}, imageParams)
  clonedParams.timestamp = Date.now()

  // Rerolls and edits can start from a batched request or one of its images.
  // A new row is only batched if createPendingJob decides it should be.
  for (const field of BATCH_FIELDS) {
    delete (clonedParams as unknown as Record<string, unknown>)[field]
  }

  const hasImg2ImgMask =
    clonedParams.source_processing === SourceProcessing.Img2Img &&
    clonedParams.source_mask

  const needsImg2ImgMask =
    clonedParams.source_processing === SourceProcessing.InPainting &&
    clonedParams.models &&
    clonedParams.models[0] &&
    clonedParams.models[0].indexOf('_inpainting') === -1

  // I believe this is deprecated as of ComfyUI worker upgrades?
  if (hasImg2ImgMask || needsImg2ImgMask) {
    clonedParams.source_processing = SourceProcessing.InPainting

    // TODO: Importing this causes Fabric to be built as part of
    // app chunk, doubling size of initial JS library. Find a way to split this out.
    // const CreateCanvas = (await import('../models/CreateCanvas')).default

    // clonedParams.source_mask = await CreateCanvas.invert(
    //   `data:image/webp;base64,${clonedParams.source_mask}`,
    //   true
    // )
  }

  return clonedParams
}

export const createPendingRerollJob = async (
  imageParams: CreateImageRequest
) => {
  const clonedParams = await cloneImageParams(imageParams)
  return await addPendingJobToDexieDb(clonedParams)
}

const addTriggerToPrompt = ({
  prompt,
  model
}: {
  prompt: string
  model: string
}) => {
  let triggers = ''
  if (modelStore.state.modelDetails[model]) {
    const triggerArray = modelStore?.state?.modelDetails[model]?.trigger ?? []

    if (triggerArray.length > 0) {
      // Instead of adding all trigger words at once to prompt, randomly pick one:
      triggers = triggerArray[Math.floor(Math.random() * triggerArray.length)]
    }
  }

  if (triggers) {
    return `${triggers} ${prompt}`
  }

  return prompt
}

export const createPendingJob = async (imageParams: CreateImageRequest) => {
  const { prompt } = imageParams
  let { numImages = 1 } = imageParams

  if (!prompt || !prompt?.trim()) {
    return []
  }

  // Clean up any useMulti options:
  imageParams.useAllModels = false
  imageParams.useAllSamplers = false
  imageParams.useMultiClip = false
  imageParams.useMultiDenoise = false
  imageParams.useMultiGuidance = true
  imageParams.useMultiSteps = false
  imageParams.multiClip = []
  imageParams.multiDenoise = []
  imageParams.multiGuidance = []
  imageParams.multiSteps = []

  if (isNaN(numImages) || numImages < 1) {
    numImages = 1
  } else if (numImages > MAX_IMAGES_PER_JOB) {
    numImages = MAX_IMAGES_PER_JOB
  }

  let clonedParams

  if (imageParams.models.length > 1) {
    for (const model of imageParams.models) {
      clonedParams = await cloneImageParams(imageParams)
      clonedParams.models = [model]

      if (model === 'stable_diffusion_2.0') {
        clonedParams.sampler = 'dpmsolver'
      }

      try {
        const triggerCount = AppSettings.get('modelAutokeywords')
          ? modelTriggerCount(clonedParams.models[0])
          : 0
        if (
          batchingEnabled() &&
          !needsPerImageRequests(clonedParams, triggerCount)
        ) {
          clonedParams.modelVersion = getModelVersion(clonedParams.models[0])
          if (AppSettings.get('modelAutokeywords')) {
            clonedParams.prompt = addTriggerToPrompt({
              prompt,
              model: clonedParams.models[0]
            })
          }
          await addBatchedPendingJobs(clonedParams, numImages)
          continue
        }

        for (let i = 0; i < numImages; i++) {
          if (clonedParams.models[0] === 'random') {
            clonedParams.models = [
              CreateImageRequest.getRandomModel({ imageParams: clonedParams })
            ]
          }
          clonedParams.modelVersion = getModelVersion(clonedParams.models[0])

          if (AppSettings.get('modelAutokeywords')) {
            clonedParams.prompt = addTriggerToPrompt({
              prompt,
              model: clonedParams.models[0]
            })
          }

          if (clonedParams.orientation === 'random') {
            clonedParams = {
              ...clonedParams,
              ...CreateImageRequest.getRandomOrientation()
            }
          }

          if (clonedParams.sampler === 'random') {
            clonedParams.sampler = CreateImageRequest.getRandomSampler({
              steps: clonedParams.steps,
              source_processing: clonedParams.source_processing
            })
          }

          await addPendingJobToDexieDb(clonedParams)
        }
      } catch (err) {}
    }

    return {
      success: true
    }
  }

  if (batchingEnabled() && !needsPerImageRequests(imageParams)) {
    clonedParams = await cloneImageParams(imageParams)
    clonedParams.modelVersion = getModelVersion(clonedParams.models[0])
    await addBatchedPendingJobs(clonedParams, numImages)
    return {
      success: true
    }
  }

  const count = Array(Number(numImages)).fill(0)

  // eslint-disable-next-line no-unused-vars, @typescript-eslint/no-unused-vars
  for (const _num of count) {
    clonedParams = await cloneImageParams(imageParams)
    clonedParams.modelVersion = getModelVersion(clonedParams.models[0])

    if (clonedParams.orientation === 'random') {
      clonedParams = {
        ...clonedParams,
        ...CreateImageRequest.getRandomOrientation()
      }
    }

    if (clonedParams.sampler === 'random') {
      clonedParams.sampler = CreateImageRequest.getRandomSampler({
        steps: clonedParams.steps,
        source_processing: clonedParams.source_processing
      })
    }

    await addPendingJobToDexieDb(clonedParams)
  }

  return {
    success: true
  }
}
