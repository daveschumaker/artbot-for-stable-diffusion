import { DEFAULT_SAMPLER_ARRAY, MAX_IMAGES_PER_JOB } from '_constants'
import AppSettings from 'app/_data-models/AppSettings'
import type CreateImageRequest from 'app/_data-models/CreateImageRequest'
import { modelStore } from 'app/_store/modelStore'
import { promptMatrix } from './promptUtils'
import { perImageReason, splitIntoRequests } from './batchRequests'

type Values = string | number[]
interface PlanInput {
  numImages: number
  models?: string[]
  sampler?: string
  orientationType?: string
  prompt?: string
  negative?: string
  source_image?: string
  useFavoriteModels?: boolean
  useMultiClip?: boolean
  useMultiDenoise?: boolean
  useMultiGuidance?: boolean
  useMultiSteps?: boolean
  useMultiSamplers?: boolean
  useAllSamplers?: boolean
  multiClip?: Values
  multiDenoise?: Values
  multiGuidance?: Values
  multiSteps?: Values
  multiSamplers?: string[]
}

export function submissionModels(input: PlanInput) {
  if (!input.useFavoriteModels)
    return input.models?.length ? input.models : ['']
  const favorites = Object.keys(AppSettings.get('favoriteModels') || {})
  return favorites.length ? favorites : ['stable_diffusion']
}

const numbers = (values: Values = '') =>
  Array.isArray(values)
    ? values
    : values.length
      ? values
          .replace(/["']/g, '')
          .split(',')
          .map(Number)
          .filter(Number.isFinite)
      : []

// Count each dimension without materializing the Cartesian product on every keystroke.
function dimensions(input: PlanInput) {
  const axes: Partial<CreateImageRequest>[][] = []
  if (input.useMultiClip)
    axes.push(numbers(input.multiClip).map((clipskip) => ({ clipskip })))
  if (input.useMultiGuidance)
    axes.push(numbers(input.multiGuidance).map((cfg_scale) => ({ cfg_scale })))
  if (input.useMultiSteps)
    axes.push(numbers(input.multiSteps).map((steps) => ({ steps })))
  if (input.useMultiDenoise && input.source_image)
    axes.push(
      numbers(input.multiDenoise).map((denoising_strength) => ({
        denoising_strength
      }))
    )
  if (input.useMultiSamplers || input.useAllSamplers) {
    const samplers =
      submissionModels(input)[0] === 'stable_diffusion_2'
        ? ['dpmsolver']
        : input.useMultiSamplers
          ? input.multiSamplers ?? []
          : DEFAULT_SAMPLER_ARRAY
    axes.push(samplers.map((sampler) => ({ sampler })))
  }
  axes.push(promptMatrix(input.prompt).map((prompt) => ({ prompt })))
  axes.push(promptMatrix(input.negative).map((negative) => ({ negative })))
  return axes.filter((axis) => axis.length)
}

export function expandSubmission(input: CreateImageRequest) {
  const axes = dimensions(input)
  if (!axes.length) return []
  return axes.reduce<CreateImageRequest[]>(
    (rows, axis) =>
      rows.flatMap((row) => axis.map((fields) => ({ ...row, ...fields }))),
    [input]
  )
}

export const imageQuantity = (numImages: number) =>
  Math.max(1, Math.min(MAX_IMAGES_PER_JOB, Math.floor(Number(numImages) || 1)))

export function modelPlan(
  model: string,
  multi: boolean,
  sampler?: string,
  orientation?: string
) {
  const addTrigger = multi && AppSettings.get('modelAutokeywords')
  const selectedSampler =
    multi && model === 'stable_diffusion_2.0' ? 'dpmsolver' : sampler
  const reason = perImageReason(
    { models: [model], sampler: selectedSampler, orientation },
    addTrigger ? modelStore?.state?.modelDetails?.[model]?.trigger?.length : 0
  )
  return { addTrigger, sampler: selectedSampler, reason }
}

export function summarizeSubmission(input: PlanInput) {
  const axes = dimensions(input)
  const models = submissionModels(input)
  const count = imageQuantity(input.numImages)
  const variants = axes.reduce((total, axis) => total * axis.length, 1)
  const images = variants * models.length * count
  if (!AppSettings.get('batchImageRequests') || images < 2) return { images }
  const samplers = axes.find((axis) => 'sampler' in axis[0]) ?? [
    { sampler: input.sampler }
  ]
  const copies = variants / samplers.length
  const chunks = splitIntoRequests(count)
  const reasons = new Set<string>()
  const sizes: number[] = []
  let requests = 0
  for (const model of models) {
    for (const { sampler } of samplers) {
      const { reason } = modelPlan(
        model,
        models.length > 1,
        sampler,
        input.orientationType
      )
      if (reason && count > 1) reasons.add(reason)
      requests += copies * (reason ? count : chunks.length)
      if (requests <= 6) {
        for (let i = 0; i < copies; i++)
          sizes.push(...(reason ? Array(count).fill(1) : chunks))
      }
    }
  }
  const breakdown =
    requests > 1 && requests <= 6 ? ' (' + sizes.join(' + ') + ')' : ''
  const fallback = reasons.size
    ? '. One request per image for ' + [...reasons].join(', ') + '.'
    : ''
  return {
    images,
    description:
      images +
      ' images · ' +
      requests +
      ' Horde request' +
      (requests === 1 ? '' : 's') +
      breakdown +
      fallback
  }
}
