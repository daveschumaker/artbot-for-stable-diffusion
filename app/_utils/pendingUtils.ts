import { MAX_IMAGES_PER_JOB } from '_constants'
import CreateImageRequest from 'app/_data-models/CreateImageRequest'
import { uuidv4 } from './appUtils'
import { getModelVersion } from './modelUtils'
import { modelStore } from 'app/_store/modelStore'
import { SourceProcessing } from './promptUtils'
import { setPendingJob } from 'app/_controllers/pendingJobsCache'
import AppSettings from 'app/_data-models/AppSettings'
import { addPendingJobToDexie } from './db'
import { db } from 'app/_db/dexie'
import { needsPerImageRequests, splitIntoRequests } from './batchRequests'

const BATCH_FIELDS = [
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
  'batchIndex',
  'hordeRequestId'
]

const batchingEnabled = () => AppSettings.get('batchImageRequests') === true

const modelTriggerCount = (model: string) =>
  modelStore?.state?.modelDetails?.[model]?.trigger?.length ?? 0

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

const planPendingJobs = async (imageParams: CreateImageRequest) => {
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

  const rows: CreateImageRequest[] = []
  const multiModel = imageParams.models.length > 1
  const addTrigger = multiModel && AppSettings.get('modelAutokeywords')
  const models = imageParams.models.length ? imageParams.models : ['']
  for (const model of models) {
    const base = await cloneImageParams(imageParams)
    if (multiModel) base.models = [model]
    if (multiModel && model === 'stable_diffusion_2.0')
      base.sampler = 'dpmsolver'
    const batch =
      batchingEnabled() &&
      !needsPerImageRequests(base, addTrigger ? modelTriggerCount(model) : 0)
    const sizes = batch
      ? splitIntoRequests(numImages)
      : Array.from({ length: numImages }, () => 1)
    for (const size of sizes) {
      const row = { ...base, jobId: uuidv4() }
      if (model === 'random')
        row.models = [CreateImageRequest.getRandomModel(row)]
      row.modelVersion = getModelVersion(row.models[0])
      if (addTrigger)
        row.prompt = addTriggerToPrompt({ prompt, model: row.models[0] })
      if (row.orientation === 'random')
        Object.assign(row, CreateImageRequest.getRandomOrientation())
      if (row.sampler === 'random')
        row.sampler = CreateImageRequest.getRandomSampler({
          steps: row.steps,
          source_processing: row.source_processing
        })
      if (batch) row.batchSize = size
      rows.push(row)
    }
  }
  return rows
}

export const createPendingJobs = async (requests: CreateImageRequest[]) => {
  const rows = (await Promise.all(requests.map(planPendingJobs))).flat()
  if (!rows.length) return []
  const saved = await db.transaction('rw', db.pending, async () => {
    const saved = []
    for (const row of rows) {
      const id = await addPendingJobToDexie(row)
      saved.push({ ...row, id })
    }
    return saved
  })
  saved.forEach(setPendingJob)
  return { success: true }
}

export const createPendingJob = (request: CreateImageRequest) =>
  createPendingJobs([request])
