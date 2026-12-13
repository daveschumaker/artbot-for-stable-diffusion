'use client'

import DefaultPromptInput from 'app/_data-models/DefaultPromptInput'
import PromptInputSettings from 'app/_data-models/PromptInputSettings'
import React, {
  createContext,
  useContext,
  useMemo,
  useReducer,
  useState
} from 'react'

type InputContextType = {
  input: DefaultPromptInput
  setInput: React.Dispatch<any>
  pageLoaded: boolean
  setPageLoaded: React.Dispatch<React.SetStateAction<boolean>>
}

type InputState = InstanceType<typeof DefaultPromptInput>
export type InputAction =
  | Partial<InputState>
  | ((current: InputState) => Partial<InputState> | null)
type Options = Omit<InputState, 'prompt' | 'negative'>
type Draft = { input: InputState; options: Options }

function draft(input: InputState): Draft {
  const options: Options & Partial<InputState> = { ...input }
  delete options.prompt
  delete options.negative
  return { input, options }
}

interface InputProviderProps {
  children: React.ReactNode
}

const defaultInputContext: InputContextType = {
  input: {} as DefaultPromptInput,
  setInput: () => {},
  pageLoaded: false,
  setPageLoaded: () => {}
}

const InputContext = createContext<InputContextType>(defaultInputContext)
const OptionsContext = createContext<{
  input: Options
  setInput: InputContextType['setInput']
}>(defaultInputContext)
export const useInputOptions = () => useContext(OptionsContext)
// The sidebar needs the current mount's readiness without subscribing to
// every prompt keystroke.
const InputReady = createContext(false)
export const useInputReady = () => useContext(InputReady)

export const useInput = () => {
  return useContext(InputContext)
}

export const InputProvider: React.FC<InputProviderProps> = ({ children }) => {
  const [pageLoaded, setPageLoaded] = useState(false)

  const inputReducer = (state: Draft, action: InputAction): Draft => {
    const newState = typeof action === 'function' ? action(state.input) : action
    if (!newState) return state
    const updatedInputState = { ...state.input, ...newState }

    if (pageLoaded) {
      PromptInputSettings.saveAllInput(updatedInputState)
    }

    // Keep text edits synchronous for validation, autosave and submission.
    // Controls that only read options can reuse their previous snapshot.
    return Object.keys(newState).every(
      (key) => key === 'prompt' || key === 'negative'
    )
      ? { input: updatedInputState, options: state.options }
      : draft(updatedInputState)
  }

  const [{ input, options }, setInput] = useReducer(
    inputReducer,
    undefined,
    () => draft(new DefaultPromptInput())
  )
  const controls = useMemo(() => ({ input: options, setInput }), [options])

  return (
    <InputContext.Provider
      value={{ input, setInput, pageLoaded, setPageLoaded }}
    >
      <OptionsContext.Provider value={controls}>
        <InputReady.Provider value={pageLoaded}>{children}</InputReady.Provider>
      </OptionsContext.Provider>
    </InputContext.Provider>
  )
}
