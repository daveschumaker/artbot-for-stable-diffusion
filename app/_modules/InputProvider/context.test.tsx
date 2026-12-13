/** @jest-environment jsdom */
import { act, render } from '@testing-library/react'
import { InputProvider, useInput, useInputOptions } from './context'
import PromptInputSettings from 'app/_data-models/PromptInputSettings'

jest.mock('app/_data-models/PromptInputSettings', () => ({
  __esModule: true,
  default: { saveAllInput: jest.fn() }
}))

test('text edits update the full draft without rendering option controls', () => {
  let full!: ReturnType<typeof useInput>
  let controls!: ReturnType<typeof useInputOptions>
  const rendered = jest.fn()
  function Prompt() {
    full = useInput()
    return null
  }
  function Controls() {
    controls = useInputOptions()
    rendered()
    return null
  }

  render(
    <InputProvider>
      <Prompt />
      <Controls />
    </InputProvider>
  )
  act(() => full.setPageLoaded(true))
  rendered.mockClear()
  act(() => full.setInput({ prompt: 'river' }))
  act(() => full.setInput({ negative: 'fog' }))
  expect(rendered).not.toHaveBeenCalled()
  expect(full.input).toMatchObject({ prompt: 'river', negative: 'fog' })

  act(() => controls.setInput({ numImages: 3 }))
  expect(rendered).toHaveBeenCalledTimes(1)
  expect(controls.input.numImages).toBe(3)
  expect(PromptInputSettings.saveAllInput).toHaveBeenLastCalledWith(
    expect.objectContaining({ prompt: 'river', negative: 'fog', numImages: 3 })
  )
  act(() =>
    full.setInput((current: typeof full.input) =>
      current.prompt === 'river' ? { prompt: '' } : null
    )
  )
  expect(full.input.prompt).toBe('')
  expect(rendered).toHaveBeenCalledTimes(1)
  act(() => full.setInput({ prompt: 'lake', models: ['landscape'] }))
  expect(controls.input.models).toEqual(['landscape'])
  expect(full.input.prompt).toBe('lake')
})
