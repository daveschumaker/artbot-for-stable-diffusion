import { useEffect, useMemo, useState } from 'react'
import { useStore } from 'statery'
import AppSettings, { SETTINGS_EVENT } from 'app/_data-models/AppSettings'
import type DefaultPromptInput from 'app/_data-models/DefaultPromptInput'
import ImageModels from 'app/_data-models/ImageModels'
import { modelStore } from 'app/_store/modelStore'
import { SELECTION_KEY } from 'app/_backup/platform'

const readHidden = (): Record<string, boolean> =>
  AppSettings.get('hiddenModels') || {}

export function useAvailableModels({
  input,
  filterNsfw = false,
  sort = 'workers'
}: {
  input: Pick<
    DefaultPromptInput,
    'source_image' | 'source_mask' | 'source_processing'
  >
  filterNsfw?: boolean
  sort?: string
}) {
  // GlobalDataSync owns both requests and refreshes the store in the background.
  const { availableModels, modelDetails } = useStore(modelStore)
  const { source_image, source_mask, source_processing } = input
  const [hidden, setHidden] = useState(readHidden)
  useEffect(() => {
    const refresh = () => setHidden(readHidden())
    const onStorage = (event: StorageEvent) => {
      if (
        !event.key ||
        event.key === 'appConfig' ||
        event.key === SELECTION_KEY
      )
        refresh()
    }
    window.addEventListener(SETTINGS_EVENT, refresh)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(SETTINGS_EVENT, refresh)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const filteredModels = useMemo(
    () =>
      ImageModels.getValidModels({
        input: { source_image, source_mask, source_processing },
        availableModels,
        modelDetails,
        hidden,
        filterNsfw,
        sort
      }),
    [
      source_image,
      source_mask,
      source_processing,
      availableModels,
      modelDetails,
      hidden,
      filterNsfw,
      sort
    ]
  )
  const modelsOptions = useMemo(
    () => ImageModels.dropdownOptions({ filteredModels }),
    [filteredModels]
  )

  return [modelsOptions, filteredModels]
}
