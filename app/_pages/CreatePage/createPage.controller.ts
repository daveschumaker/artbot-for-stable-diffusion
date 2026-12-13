import { submissionModels } from 'app/_utils/submissionPlan'
import AppSettings from 'app/_data-models/AppSettings'
import DefaultPromptInput from 'app/_data-models/DefaultPromptInput'
import { Dispatch } from 'react'
import { resetSavedDrawingState } from 'app/_store/canvasStore'
import type { InputAction } from 'app/_modules/InputProvider/context'
import { logDataForDebugging } from 'app/_utils/debugTools'
import { showErrorToast, showSuccessToast } from 'app/_utils/notificationUtils'
import { SourceProcessing, savePromptHistory } from 'app/_utils/promptUtils'
import PromptInputSettings from 'app/_data-models/PromptInputSettings'
import { updateAdEventTimestamp } from 'app/_store/appStore'

interface CreateClick {
  pending: boolean
  input: DefaultPromptInput
  setPending: Dispatch<boolean>
  setErrors: Dispatch<any>
  setInput: Dispatch<InputAction>
  router: any
  disableRedirect?: boolean
}

export const handleCreateClick = async ({
  pending,
  input,
  setPending,
  setErrors,
  setInput,
  router,
  disableRedirect = false
}: CreateClick) => {
  if (pending) {
    return
  }

  if (!input?.prompt || input?.prompt.trim() === '') {
    setErrors({ PROMPT_EMPTY: true })
    return
  }

  updateAdEventTimestamp()
  setPending(true)

  const inputToSubmit = { ...input }

  // Handle weird error that's been cropping up where canvas is empty but inpainting is true:
  if (
    !input.source_mask &&
    !input.source_image &&
    input.source_processing === SourceProcessing.InPainting
  ) {
    inputToSubmit.source_processing = SourceProcessing.Prompt
    await PromptInputSettings.updateSavedInput_NON_DEBOUNCED({
      ...inputToSubmit
    })
  }

  if (
    !input.source_mask &&
    input.source_image &&
    input.source_processing === SourceProcessing.InPainting
  ) {
    inputToSubmit.source_processing = SourceProcessing.Img2Img
    await PromptInputSettings.updateSavedInput_NON_DEBOUNCED({
      ...inputToSubmit
    })
  }

  if (input.source_mask && !input.source_image) {
    inputToSubmit.source_processing = SourceProcessing.Prompt
    inputToSubmit.source_mask = ''

    await PromptInputSettings.updateSavedInput_NON_DEBOUNCED({
      ...inputToSubmit
    })
  }

  // Silently update PonyXL CLIP if too low:
  if (
    input.models?.[0].toLowerCase().indexOf('pony') !== -1 &&
    inputToSubmit.clipskip === 1
  ) {
    inputToSubmit.clipskip = 2
  }

  inputToSubmit.models = submissionModels(input)

  savePromptHistory(input.prompt)

  // Set pending and capture the submitted draft before waiting for code.
  // A failed chunk load must leave the form usable and the prompt intact.
  let result
  try {
    const [{ default: CreateImageRequest }, { createImageJob }] =
      await Promise.all([
        import('app/_data-models/CreateImageRequest'),
        import('app/_utils/V2/createImageJob')
      ])
    const request = new CreateImageRequest(inputToSubmit)
    logDataForDebugging({
      name: 'index#handle_submit.CreateImageRequest',
      data: request
    })
    result = await createImageJob(request)
  } catch {
    setPending(false)
    showErrorToast({
      message: 'Could not prepare this request. Your prompt is ready to retry.'
    })
    return
  }
  if (!result.success) {
    setPending(false)
    showErrorToast({
      message:
        result.message ||
        'Could not queue this request. Your prompt is ready to retry.'
    })
    return
  }
  if (!AppSettings.get('savePromptOnCreate')) {
    setInput((current) =>
      current.prompt === input.prompt ? { prompt: '' } : null
    )
  }

  if (!AppSettings.get('stayOnCreate') && !disableRedirect) {
    if (!AppSettings.get('saveInputOnCreate')) {
      resetSavedDrawingState()
    }

    if (!AppSettings.get('saveCanvasOnCreate')) {
      await PromptInputSettings.delete('source_image')
      await PromptInputSettings.delete('source_mask')
    }

    router.push('/pending')
  } else {
    showSuccessToast({ message: 'Image requested!' })
    setPending(false)
  }
}
