import { AiHordeEmbedding, SavedLora } from '_types/artbot'
import { Common, ImageSize, JobStatus } from '_types'
import { uuidv4 } from 'app/_utils/appUtils'
import { randomSampler } from 'app/_utils/imageRequestOptions'
import { ImageOrientation } from './ImageOrientation'
import { getModelVersion, validModelsArray } from 'app/_utils/modelUtils'
import { SourceProcessing } from 'app/_utils/promptUtils'
import AppSettings from './AppSettings'
import DefaultPromptInput from './DefaultPromptInput'
import { CONTROL_TYPES } from '_types/horde'
import {
  DEFAULT_DENOISING_STRENGTH,
  normalizeDenoisingStrength
} from 'app/_utils/denoisingStrength'

interface IRandomSampler {
  source_processing: string
  steps: number
}

class CreateImageRequest {
  base64String: string
  // Images requested from the Horde in one request (params.n). Only set on
  // batched pending rows; see app/_utils/batchRequests.ts.
  batchSize?: number
  canvasData: any
  cfg_scale: number
  clipskip: number
  control_type: CONTROL_TYPES
  denoising_strength: number | Common.Empty
  facefixer_strength?: number
  favorited: false
  height: number
  hires: boolean
  kudos: number
  id: number
  image_is_control: boolean
  jobId: string
  jobStatus: JobStatus
  jobTimestamp: number
  karras: boolean
  loras: SavedLora[]
  maskData: any
  models: Array<string>
  modelVersion: string
  multiClip: Array<number>
  multiDenoise: Array<number>
  multiGuidance: Array<number>
  multiSamplers: Array<string>
  multiSteps: Array<number>
  negative: string
  numImages: number
  orientation: string
  parentJobId: string
  post_processing: Array<string>
  preset: string[]
  prompt: string
  return_control_map: boolean
  sampler: string
  seed: string
  shareImagesExternally: boolean
  source_image: string
  source_mask: string
  source_processing: SourceProcessing
  steps: number
  tiling: boolean
  tis: AiHordeEmbedding[]
  timestamp?: number
  triggers: Array<string>
  upscaled: boolean
  useAllModels: boolean
  useAllSamplers: boolean
  useMultiClip: boolean
  useMultiDenoise: boolean
  useMultiGuidance: boolean
  useMultiSamplers: boolean
  useMultiSteps: boolean
  useXyPlot: boolean
  width: number
  worker_id: string
  worker_name: string
  workflow?: 'qr_code' | ''
  extra_texts?: Array<{
    text: string
    reference: string
  }> | null

  constructor({
    canvasData = null,
    cfg_scale = 7,
    clipskip = 1,
    control_type = '' as CONTROL_TYPES,
    denoising_strength = DEFAULT_DENOISING_STRENGTH,
    facefixer_strength = 0.75,
    height = 512,
    hires = false,
    image_is_control = false,
    karras = true,
    loras = [],
    maskData = null,
    models = [],
    multiClip = '',
    multiDenoise = '',
    multiGuidance = '',
    multiSamplers = [],
    multiSteps = '',
    negative = '',
    numImages = 1,
    orientationType = 'square',
    parentJobId = '',
    post_processing = [],
    preset = [],
    prompt = '',
    return_control_map = false,
    sampler = 'k_euler',
    seed = '',
    source_image = '',
    source_mask = '',
    source_processing = SourceProcessing.Prompt,
    steps = 20,
    tiling = false,
    tis = [],
    triggers = [],
    upscaled = false,
    useAllSamplers = false,
    useMultiClip = false,
    useMultiDenoise = false,
    useMultiGuidance = false,
    useMultiSamplers = false,
    useMultiSteps = false,
    useXyPlot = false,
    width = 512,
    workflow = '',
    extra_texts = null
  }: DefaultPromptInput) {
    this.cfg_scale = Number(cfg_scale)
    this.jobStatus = JobStatus.Waiting
    this.jobTimestamp = Date.now()

    // Orientation settings
    if (orientationType === 'random') {
      this.orientation = 'random'
      this.width = 512
      this.height = 512
    } else {
      this.orientation = orientationType
      this.height = height
      this.width = width
    }

    // Stable Diffusion models look best on at least 768 x 768
    if (
      models[0].indexOf('stable_diffusion_2') >= 0 &&
      this.orientation === 'square'
    ) {
      this.width = 768
      this.height = 768
    }

    // SDXL models look best on at least 1024 x 1024
    if (
      models[0].includes('SDXL') &&
      this.orientation === 'square' &&
      this.width < 1024
    ) {
      this.width = 1024
      this.height = 1024
    }

    this.karras = Boolean(karras)
    this.kudos = 0
    this.hires = Boolean(hires)
    this.clipskip = Number(clipskip)

    if (models.length === 0) {
      sampler = 'k_euler_a'
    }

    this.models = [...models]
    this.sampler = String(sampler)

    // https://github.com/daveschumaker/artbot-for-stable-diffusion/issues/21
    if (this.sampler === 'dpmsolver' && this.models.length > 1) {
      this.sampler = 'k_euler_a'
    }

    this.negative = String(negative)
    this.numImages = Number(numImages)
    this.parentJobId = String(parentJobId) || uuidv4()
    this.post_processing = [...post_processing]
    this.preset = [...preset]
    this.prompt = prompt ? String(prompt).trim() : ''
    this.sampler = String(sampler)
    this.seed = String(seed)
    this.source_image = String(source_image)
    this.source_mask = String(source_mask)
    this.source_processing = source_processing
    this.loras = [...loras]
    this.tis = [...tis]
    this.upscaled = upscaled || false
    this.workflow = workflow
    this.extra_texts = extra_texts

    if (
      this.post_processing.includes('GFPGAN') ||
      this.post_processing.includes('CodeFormers')
    ) {
      this.facefixer_strength = facefixer_strength
    }

    if (
      source_processing === SourceProcessing.Img2Img ||
      source_processing === SourceProcessing.InPainting
    ) {
      this.denoising_strength = normalizeDenoisingStrength(denoising_strength)
    } else {
      this.denoising_strength = Common.Empty
    }

    this.control_type = control_type
    this.image_is_control = Boolean(image_is_control)
    this.return_control_map = Boolean(return_control_map)

    if (!source_image || source_mask) {
      this.control_type = '' as CONTROL_TYPES
    }

    this.multiClip = []
    this.multiDenoise = []
    this.multiGuidance = []
    this.multiSamplers = [...multiSamplers]
    this.multiSteps = []
    this.steps = Number(steps)
    this.triggers = [...triggers]
    // "Use all models" was removed. Older saved input can still have it set.
    this.useAllModels = false
    this.useAllSamplers = Boolean(useAllSamplers)
    this.useMultiClip = Boolean(useMultiClip)
    this.useMultiDenoise = Boolean(useMultiDenoise)
    this.useMultiGuidance = Boolean(useMultiGuidance)
    this.useMultiSamplers = Boolean(useMultiSamplers)
    this.useMultiSteps = Boolean(useMultiSteps)
    this.useXyPlot = Boolean(useXyPlot)

    this.shareImagesExternally = AppSettings.get('shareImagesExternally')

    if (this.models.length === 1 && this.models[0] !== 'random') {
      this.modelVersion = getModelVersion(this.models[0])
    } else {
      // PendingUtils will set modelVersion in the case of random images, multiple images, etc.
      this.modelVersion = ''
    }

    if (useMultiClip && multiClip.length > 0) {
      let cleanMultiClip = multiClip.replace(`"`, '')
      cleanMultiClip = cleanMultiClip.replace(`'`, '')

      let values = cleanMultiClip.split(',')
      values.forEach((value) => {
        if (isNaN(Number(value))) {
          return
        }

        this.multiClip.push(Number(value))
      })
    }

    if (useMultiDenoise && multiDenoise.length > 0) {
      let cleanMultiDenoise = multiDenoise.replace(`"`, '')
      cleanMultiDenoise = cleanMultiDenoise.replace(`'`, '')

      let values = cleanMultiDenoise.split(',')
      values.forEach((value) => {
        if (isNaN(Number(value))) {
          return
        }

        this.multiDenoise.push(normalizeDenoisingStrength(value))
      })
    }

    if (useMultiSteps && multiSteps.length > 0) {
      let cleanMultiSteps = multiSteps.replace(`"`, '')
      cleanMultiSteps = cleanMultiSteps.replace(`'`, '')

      let values = cleanMultiSteps.split(',')
      values.forEach((value) => {
        if (isNaN(Number(value))) {
          return
        }

        this.multiSteps.push(Number(value))
      })
    }

    if (useMultiGuidance && multiGuidance.length > 0) {
      let cleanMulti = multiGuidance.replace(`"`, '')
      cleanMulti = cleanMulti.replace(`'`, '')

      let values = cleanMulti.split(',')
      values.forEach((value) => {
        if (isNaN(Number(value))) {
          return
        }

        this.multiGuidance.push(Number(value))
      })
    }

    this.canvasData = canvasData
    this.maskData = maskData

    this.tiling = tiling

    if (this.source_image || this.source_mask) {
      this.tiling = false
    }

    this.id = 0
    this.base64String = ''
    this.favorited = false
    this.jobId = ''
    this.worker_id = ''
    this.worker_name = ''
  }

  static getRandomModel(imageParams: any) {
    const currentModels = validModelsArray({ imageParams })
    return currentModels[Math.floor(Math.random() * currentModels.length)].name
  }

  static getRandomOrientation() {
    const imageSize: ImageSize = ImageOrientation.getOrientationDetails({
      orientation: 'random'
    })

    return {
      orientation: imageSize.orientation,
      height: Number(imageSize.height),
      width: Number(imageSize.width)
    }
  }

  static getRandomSampler({ source_processing, steps }: IRandomSampler) {
    const isImg2Img = source_processing !== SourceProcessing.Prompt
    return randomSampler(steps, isImg2Img)
  }

  static toDefaultPromptInput = (
    imageDetails: CreateImageRequest
  ): DefaultPromptInput => {
    const promptInput: DefaultPromptInput = {
      canvasData: imageDetails.canvasData,
      cfg_scale: imageDetails.cfg_scale,
      clipskip: imageDetails.clipskip,
      control_type: imageDetails.control_type,
      denoising_strength: imageDetails.denoising_strength,
      facefixer_strength: imageDetails.facefixer_strength ?? 0.75,
      height: imageDetails.height,
      hires: imageDetails.hires,
      image_is_control: imageDetails.image_is_control,
      imageType: '',
      karras: imageDetails.karras,
      loras: imageDetails.loras,
      maskData: imageDetails.maskData,
      models: imageDetails.models,
      multiClip: '',
      multiDenoise: '',
      multiGuidance: '',
      multiSamplers: [],
      multiSteps: '',
      negative: imageDetails.negative,
      numImages: imageDetails.numImages,
      orientationType: imageDetails.orientation,
      parentJobId: imageDetails.parentJobId,
      post_processing: imageDetails.post_processing,
      preset: imageDetails.preset,
      prompt: imageDetails.prompt,
      return_control_map: imageDetails.return_control_map,
      sampler: imageDetails.sampler,
      seed: imageDetails.seed,
      source_image: imageDetails.source_image,
      source_mask: imageDetails.source_mask,
      source_processing: imageDetails.source_processing,
      steps: imageDetails.steps,
      tiling: imageDetails.tiling,
      tis: imageDetails.tis,
      triggers: imageDetails.triggers,
      upscaled: imageDetails.upscaled,
      useAllModels: imageDetails.useAllModels,
      useAllSamplers: imageDetails.useAllSamplers,
      useFavoriteModels: false,
      useMultiClip: false,
      useMultiDenoise: false,
      useMultiGuidance: false,
      useMultiSamplers: false,
      useMultiSteps: false,
      useXyPlot: false,
      width: imageDetails.width,

      // Records loaded from IndexedDB can lack these fields, so they can be
      // undefined here even though DefaultPromptInput declares them required.
      // The value is passed through unchanged.
      workflow: imageDetails.workflow as DefaultPromptInput['workflow'],
      extra_texts: imageDetails.extra_texts as DefaultPromptInput['extra_texts']
    }

    return promptInput
  }
}

export default CreateImageRequest
