import type DefaultPromptInput from 'app/_data-models/DefaultPromptInput'
import { cloneFromImage, storeCanvas } from 'app/_store/canvasStore'

export const restoreCanvasLayers = ({
  canvasData,
  maskData
}: Pick<DefaultPromptInput, 'canvasData' | 'maskData'>) => {
  storeCanvas('drawLayer', canvasData)
  storeCanvas('maskLayer', maskData)
  cloneFromImage(canvasData)
}

export const renderSavedMask = async (
  {
    maskData,
    height,
    width
  }: Pick<DefaultPromptInput, 'maskData' | 'height' | 'width'>,
  signal?: AbortSignal
) => {
  if (!maskData) return ''
  const CreateCanvas = (await import('app/_data-models/CreateCanvas')).default
  return CreateCanvas.getMaskForInput(maskData, height, width, signal)
}
