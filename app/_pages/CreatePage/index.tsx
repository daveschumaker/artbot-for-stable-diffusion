'use client'
import { libraryStorage } from 'app/_backup/platform'

import {
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { useRouter, useSearchParams } from 'next/navigation'

import { useDraftRestored } from 'app/_providers/DraftStartup'
import { LibraryContent } from 'app/_providers/LibraryRecovery'
import PageTitle from 'app/_components/PageTitle'
import { loadEditPrompt, SourceProcessing } from 'app/_utils/promptUtils'
import { getBase64FromDraw, setI2iUploaded } from 'app/_store/canvasStore'
import { getDefaultPrompt } from 'app/_utils/db'
import { useStore } from 'statery'
import {
  estimateSubmission,
  summarizeSubmission
} from 'app/_utils/submissionPlan'
import PromptInputSettings from 'app/_data-models/PromptInputSettings'
import { userInfoStore } from 'app/_store/userStore'
import DefaultPromptInput from 'app/_data-models/DefaultPromptInput'
import { logToConsole } from 'app/_utils/debugTools'
import clsx from 'clsx'
import ActionPanel from 'app/_pages/CreatePage/ActionPanel'
import useComponentState from 'app/_hooks/useComponentState'
import {
  renderSavedMask,
  restoreCanvasLayers
} from 'app/_controllers/restoreCanvas'
import { handleCreateClick } from './createPage.controller'
import PromptInput from 'app/_pages/CreatePage/PromptInput'
import OptionsPanel from 'app/_pages/CreatePage/OptionsPanel'
import FlexRow from 'app/_components/FlexRow'
import CreatePageSettings from './Settings'
import FormErrorMessage from './ActionPanel/FormErrorMessage'
import { useWindowSize } from 'app/_hooks/useWindowSize'
import { useInput } from 'app/_modules/InputProvider/context'
import styles from './createPage.module.css'
import { Button } from 'app/_components/Button'
import { IconAlertTriangle, IconArrowBarToUp } from '@tabler/icons-react'
import TooltipComponent from 'app/_components/TooltipComponent'
import AdvancedOptionsPanelV2 from 'app/_modules/AdvancedOptionsPanelV2'
import TargetWorker from './TargetWorker'

const defaultState: DefaultPromptInput = new DefaultPromptInput()

const migrateLegacyInput = async (data: string) => {
  try {
    const json = JSON.parse(data)
    delete json.canvasData
    delete json.canvasStore
    delete json.maskData

    const input = new DefaultPromptInput()

    for (const key in json) {
      if (json.hasOwnProperty(key) && input.hasOwnProperty(key)) {
        // hasOwnProperty above guarantees key is a DefaultPromptInput field.
        ;(input as Record<keyof DefaultPromptInput, unknown>)[
          key as keyof DefaultPromptInput
        ] = json[key]
      }
    }

    await PromptInputSettings.updateSavedInput_NON_DEBOUNCED(input)
    libraryStorage.removeItem('PromptInputSettings')
  } catch (err) {
    console.log(`Error occurred while migrating PromptInputSettings`, err)
  }
}

type LoadDraft = (
  params: ReturnType<typeof useSearchParams>,
  signal: AbortSignal
) => Promise<void>

// Reading search parameters here keeps the rest of the form prerenderable.
function DraftLoader({ load }: { load: LoadDraft }) {
  const params = useSearchParams()
  useLayoutEffect(() => {
    const controller = new AbortController()
    load(params, controller.signal)
    return () => controller.abort()
  }, [load, params])
  return null
}

const CreatePage = ({ className }: { className: string }) => {
  const [actionPanelVisible, setActionPanelVisible] = useState(true)
  const actionPanelRef = useRef<HTMLDivElement>(null)
  const [hasError] = useState(false)

  const { input, setInput, pageLoaded, setPageLoaded } = useInput()
  // Keep the prompt interactive while React mounts the rest of the controls.
  // Only the first load is deferred. Switching panels keeps their state.
  const showOptions = useDeferredValue(pageLoaded)
  const draftRestored = useDraftRestored()
  useEffect(() => {
    if (pageLoaded) draftRestored()
  }, [pageLoaded, draftRestored])
  const { width } = useWindowSize()
  const { loggedIn } = useStore(userInfoStore)
  const [restoreStatus, setRestoreStatus] = useState<
    'loading' | 'ready' | 'mask-error'
  >('loading')

  const router = useRouter()
  const restored = useRef(false)
  const promptField = useRef<
    (HTMLTextAreaElement & { artbotEdited?: boolean }) | null
  >(null)
  const [previousPrompt, setPreviousPrompt] = useState('')

  // Edits made before pageLoaded bypass the provider's normal autosave.
  // Save only the merged draft, never the defaults shown during hydration.
  useLayoutEffect(() => {
    const field = promptField.current
    if (restoreStatus !== 'ready' || !field?.artbotEdited) return
    delete field.artbotEdited
    PromptInputSettings.saveAllInput(input)
  }, [restoreStatus, input])

  const [pending, setPending] = useState(false)

  const [errors, setErrors] = useComponentState(
    {} as { [key: string]: boolean }
  )

  const handleSubmit = useCallback(() => {
    if (restoreStatus !== 'ready') return
    handleCreateClick({
      input,
      pending,
      router,
      setErrors,
      setInput,
      setPending,
      disableRedirect: !!width && width > 1100
    })
  }, [input, pending, router, setErrors, setInput, width, restoreStatus])

  const handleEnterKeyPress = useCallback(
    (event: KeyboardEvent) => {
      // Check if Enter is pressed along with CMD (metaKey) or CTRL
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault()
        handleSubmit()
      }
    },
    [handleSubmit]
  )

  const resetInput = async () => {
    const defaultPromptResult = (await getDefaultPrompt()) || []
    const [defaultPrompt = {}] = defaultPromptResult

    const newDefaultState = Object.assign({}, defaultState, {
      negative: defaultPrompt.prompt || ''
    })

    libraryStorage.removeItem('img2img_base64')
    setInput(newDefaultState)
  }

  useEffect(() => {
    document.addEventListener('keydown', handleEnterKeyPress)

    return () => {
      document.removeEventListener('keydown', handleEnterKeyPress)
    }
  }, [handleEnterKeyPress])

  // Various input validation stuff.
  useEffect(() => {
    if (input.source_image && input.tiling) {
      setInput({ tiling: false })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input.source_image, input.tiling])

  const handleInitLoad = useCallback<LoadDraft>(
    async (params, signal) => {
      const drawing = params?.get('drawing')
      const model = params?.get('model')
      const preset = params?.get('preset')
      const prompt = params?.get('prompt')
      // Panel links drop earlier query parameters. Keep the working draft
      // unless the link explicitly asks to load a new input.
      if (
        restored.current &&
        !drawing &&
        !model &&
        !preset &&
        !prompt &&
        !params?.has('edit')
      )
        return
      const firstLoad = !restored.current
      restored.current = false
      setRestoreStatus('loading')

      const legacy = libraryStorage.getItem('PromptInputSettings')
      if (legacy) await migrateLegacyInput(legacy)
      if (signal.aborted) return

      let initialState: DefaultPromptInput
      if (drawing) {
        // loadEditPrompt types control_type as a plain string, but the saved
        // value always comes from a DefaultPromptInput's CONTROL_TYPES field.
        initialState = {
          ...new DefaultPromptInput(),
          ...(loadEditPrompt() || {}),
          // These come last because saved prompt data has an empty source image.
          source_image: getBase64FromDraw().base64,
          source_processing: SourceProcessing.Img2Img
        } as DefaultPromptInput

        logToConsole({
          data: initialState,
          name: 'LoadInput_Step_3',
          debugKey: 'DEBUG_LOAD_INPUT'
        })
      } else {
        initialState = await PromptInputSettings.load()
      }
      if (signal.aborted) return

      // Step 3. Validate various prompt parameters (e.g., correct model vs. source_processing type)
      // TODO: Move into subfolder / function?

      // Step 3a.
      if (
        initialState &&
        initialState.models &&
        initialState?.models?.length === 0
      ) {
        initialState.models = ['stable_diffusion']

        logToConsole({
          data: initialState,
          name: 'LoadInput_Step_4a',
          debugKey: 'DEBUG_LOAD_INPUT'
        })
      }

      // Step 3b.
      if (
        initialState &&
        initialState.models &&
        initialState.models[0] === 'stable_diffusion_2'
      ) {
        initialState.sampler = 'dpmsolver'
        logToConsole({
          data: initialState,
          name: 'LoadInput_Step_4b',
          debugKey: 'DEBUG_LOAD_INPUT'
        })
      }

      // Step 3c.
      if (initialState && !initialState.sampler) {
        initialState.sampler = 'k_euler'

        logToConsole({
          data: initialState,
          name: 'LoadInput_Step_4c',
          debugKey: 'DEBUG_LOAD_INPUT'
        })
      }

      // Step 3d.
      if (
        (initialState &&
          initialState.numImages &&
          isNaN(initialState.numImages)) ||
        (initialState && !initialState.numImages)
      ) {
        initialState.numImages = 1

        logToConsole({
          data: initialState,
          name: 'LoadInput_Step_4d',
          debugKey: 'DEBUG_LOAD_INPUT'
        })
      }

      // Step 3e.
      // Handle state where tiling is incorrectly set in case of img2img or inpainting
      const hasSourceImageOrMask =
        (initialState && initialState.source_image) ||
        (initialState && initialState.source_mask)
      const hasInvalidModel =
        initialState &&
        initialState.models &&
        initialState.models[0] === 'Stable Diffusion 2 Depth'
      if (
        initialState &&
        (hasSourceImageOrMask || hasInvalidModel) &&
        initialState.tiling === true
      ) {
        initialState.tiling = false
        logToConsole({
          data: initialState,
          name: 'LoadInput_Step_4e',
          debugKey: 'DEBUG_LOAD_INPUT'
        })
      }

      // Step 4. Check for other query param states.
      // Step 4a. If query param is for loading a model, set model:
      if (model) {
        initialState.models = [model]

        logToConsole({
          data: initialState,
          name: 'LoadInput_Step_5a',
          debugKey: 'DEBUG_LOAD_INPUT'
        })
      }

      // Step 4b. If query param is a prompt, set prompt:
      if (prompt) {
        initialState.prompt = prompt

        logToConsole({
          data: initialState,
          name: 'LoadInput_Step_5b',
          debugKey: 'DEBUG_LOAD_INPUT'
        })
      }

      // Step 5. Validate if inpainting or img2img
      let maskRestoreFailed = false
      if (initialState?.source_image && initialState.maskData) {
        try {
          const rendered = await renderSavedMask(initialState, signal)
          // Preserve the original request bytes when a saved image has both formats.
          initialState.source_mask ||= rendered
        } catch {
          maskRestoreFailed = true
        }
      }
      if (initialState?.source_mask && initialState?.source_image) {
        initialState.source_processing = SourceProcessing.InPainting
      } else if (initialState?.source_image) {
        initialState.source_processing = SourceProcessing.Img2Img
      } else if (initialState?.source_mask && !initialState?.source_image) {
        initialState.source_mask = ''
        initialState.source_processing = SourceProcessing.Prompt
      }

      // Step 6. Handle preset query param
      if (preset) {
        const { handleUsePreset } = await import(
          './PromptInput/StylePresetsDropdown/presetController'
        )
        const presetInput = handleUsePreset({
          key: preset,
          input: initialState as DefaultPromptInput
        })

        // presetInput spreads a full DefaultPromptInput, so the merge is complete.
        initialState = { ...initialState, ...presetInput } as DefaultPromptInput
      }

      // A newer load started while this one was waiting, so its result wins.
      if (signal.aborted) {
        return
      }

      // Step 6. Set input
      if (initialState?.source_image && !drawing) {
        restoreCanvasLayers({
          canvasData: initialState.canvasData,
          maskData: maskRestoreFailed ? null : initialState.maskData
        })
        if (initialState.source_mask) {
          setI2iUploaded({
            base64String: `data:image/webp;base64,${initialState.source_image}`,
            width: initialState.width,
            height: initialState.height
          })
        }
      }
      const field = promptField.current
      if (firstLoad && field?.artbotEdited) {
        if (initialState.prompt !== field.value)
          setPreviousPrompt(initialState.prompt)
        initialState.prompt = field.value
      } else {
        setPreviousPrompt('')
      }
      setInput({ ...(initialState as DefaultPromptInput) })
      setRestoreStatus(maskRestoreFailed ? 'mask-error' : 'ready')

      logToConsole({
        data: initialState,
        name: 'LoadInput_Step_8',
        debugKey: 'DEBUG_LOAD_INPUT'
      })

      // Step 7. Set pageLoaded so we can start error checking and auto saving input.
      restored.current = true
      setPageLoaded(true)
    },
    [setInput, setPageLoaded]
  )

  const loader = (
    <LibraryContent>
      <Suspense fallback={null}>
        <DraftLoader load={handleInitLoad} />
      </Suspense>
    </LibraryContent>
  )

  useEffect(() => {
    if (typeof width !== 'undefined' && width < 640) {
      return
    }

    // Handle if component is not visible at top of viewport
    const observerCallback = (entries: any) => {
      const entry = entries[0]
      if (entry.boundingClientRect.top < -25) {
        setActionPanelVisible(false)
      } else if (entry.isIntersecting && entry.boundingClientRect.top >= 0) {
        setActionPanelVisible(true)
      }
    }

    const observer = new IntersectionObserver(observerCallback, {
      threshold: [0, 1], // this will ensure the callback is triggered both when the element is fully visible and fully hidden
      rootMargin: '-25px 0px 0px 0px' // top margin of -25px
    })

    if (actionPanelRef.current) {
      observer.observe(actionPanelRef.current)
    }

    // Cleanup
    return () => {
      observer.disconnect()
    }
  }, [width, restoreStatus])

  const {
    images: totalImagesRequested,
    description,
    error: planError
  } = summarizeSubmission(input)

  const totalKudosCost = loggedIn ? estimateSubmission(input) : 0

  const kudosPerImage =
    totalImagesRequested < 1 ||
    isNaN(totalKudosCost) ||
    isNaN(totalImagesRequested)
      ? 'N/A'
      : Number(totalKudosCost / totalImagesRequested).toFixed(2)

  if (restoreStatus === 'mask-error') {
    return (
      <main className={className}>
        {loader}
        <PageTitle>Create a new image</PageTitle>
        <p role="alert">
          ArtBot could not restore the editable inpainting mask.
        </p>
        <Button
          onClick={() => {
            setInput({ maskData: null })
            setRestoreStatus('ready')
          }}
        >
          {input.source_mask
            ? 'Use saved mask image'
            : 'Use source image without a mask'}
        </Button>
      </main>
    )
  }

  return (
    <main className={className}>
      {loader}
      <div className="flex flex-row items-center w-full">
        <PageTitle>
          Create a new image{' '}
          {input.source_processing === 'outpainting' && '(outpainting)'}
          {input.source_processing === 'inpainting' && '(inpainting)'}
          {input.source_processing === SourceProcessing.Img2Img && '(img2img)'}
        </PageTitle>
      </div>
      <PromptInput
        promptRef={promptField}
        restoring={restoreStatus === 'loading'}
        previousPrompt={previousPrompt}
        onRestorePrompt={() => {
          setInput({ prompt: previousPrompt })
          setPreviousPrompt('')
        }}
      />
      {/* Counts, settings and submission require the complete saved draft. */}
      <fieldset
        disabled={restoreStatus === 'loading'}
        className="m-0 min-w-0 border-0 p-0"
      >
        <div className={clsx('mt-0')}>
          <FlexRow>
            <FormErrorMessage errors={errors} />
          </FlexRow>
          <FlexRow
            gap={4}
            style={{ alignItems: 'flex-start', position: 'relative' }}
          >
            <CreatePageSettings />
            <TargetWorker />

            <ActionPanel
              ref={actionPanelRef}
              disableSubmit={restoreStatus === 'loading'}
              errors={errors}
              resetInput={resetInput}
              handleSubmit={handleSubmit}
              pending={pending}
              totalImagesRequested={totalImagesRequested}
              loggedIn={loggedIn}
              totalKudosCost={totalKudosCost}
              kudosPerImage={kudosPerImage}
              batchDescription={description}
              planError={planError}
              showStylesDropdown
            />

            {!actionPanelVisible && (
              <FlexRow
                className={styles.ActionPanelFixedRow}
                gap={4}
                style={{ alignItems: 'flex-start' }}
              >
                <FlexRow
                  gap={4}
                  style={{
                    alignItems: 'flex-start',
                    justifyContent: 'flex-start'
                  }}
                >
                  <div style={{ paddingTop: '8px' }}>
                    <Button
                      id="ScrollToTopBtn"
                      size="square-small"
                      onClick={() => {
                        window.scrollTo(0, 0)
                        setActionPanelVisible(true)
                      }}
                    >
                      <IconArrowBarToUp stroke={1.5} />
                    </Button>
                    <TooltipComponent hideIcon tooltipId="ScrollToTopBtn">
                      Scroll to the top of the page
                    </TooltipComponent>
                  </div>
                  <CreatePageSettings />
                  {hasError && (
                    <div
                      style={{ paddingTop: '8px' }}
                      id="FixedActionPanelError"
                      onClick={() => {
                        window.scrollTo(0, 0)
                        setActionPanelVisible(true)
                      }}
                    >
                      <IconAlertTriangle color="red" size={36} stroke={1} />
                      <TooltipComponent
                        hideIcon
                        tooltipId="FixedActionPanelError"
                      >
                        Scroll to the top to view errors
                      </TooltipComponent>
                    </div>
                  )}
                </FlexRow>

                <ActionPanel
                  disableSubmit={restoreStatus === 'loading'}
                  errors={errors}
                  resetInput={resetInput}
                  handleSubmit={handleSubmit}
                  pending={pending}
                  batchDescription={description}
                  planError={planError}
                  totalImagesRequested={totalImagesRequested}
                  loggedIn={loggedIn}
                  totalKudosCost={totalKudosCost}
                  kudosPerImage={kudosPerImage}
                  showStylesDropdown
                />
              </FlexRow>
            )}
          </FlexRow>
        </div>

        <AdvancedOptionsPanelV2 showOptions={showOptions} />

        {showOptions && (
          <>
            <OptionsPanel setErrors={setErrors} />

            <ActionPanel
              disableSubmit={restoreStatus === 'loading'}
              errors={errors}
              resetInput={resetInput}
              handleSubmit={handleSubmit}
              pending={pending}
              batchDescription={description}
              planError={planError}
              totalImagesRequested={totalImagesRequested}
              loggedIn={loggedIn}
              totalKudosCost={totalKudosCost}
              kudosPerImage={kudosPerImage}
            />
          </>
        )}
      </fieldset>
    </main>
  )
}

export default CreatePage
