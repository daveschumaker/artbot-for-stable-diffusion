/** @jest-environment ./test-utils/jsdomWithIndexedDb.js */
import { act, renderHook } from '@testing-library/react'
import AppSettings from 'app/_data-models/AppSettings'
import DefaultPromptInput from 'app/_data-models/DefaultPromptInput'
import { setAvailableModels } from 'app/_store/modelStore'
import { useAvailableModels } from './useAvailableModels'

test('typing reuses model options while source, visibility and worker changes refresh them', () => {
  const models = [
    { name: 'A', count: 2 },
    { name: 'B', count: 5 },
    { name: 'pix2pix', count: 3 }
  ]
  setAvailableModels(models)
  const { result, rerender } = renderHook(
    (input: DefaultPromptInput) => useAvailableModels({ input }),
    { initialProps: new DefaultPromptInput() }
  )
  const options = () => result.current[0].map(({ value }) => value)
  const [initialOptions, initialModels] = result.current
  expect(options()).toEqual(['B', 'A', 'random'])

  rerender(new DefaultPromptInput({ prompt: 'a river' }))
  expect(result.current[0]).toBe(initialOptions)
  expect(result.current[1]).toBe(initialModels)

  rerender(new DefaultPromptInput({ source_image: 'image' }))
  expect(options()).toEqual(['B', 'pix2pix', 'A', 'random'])

  act(() => AppSettings.save('hiddenModels', { B: true }))
  expect(options()).toEqual(['pix2pix', 'A', 'random'])
  act(() => setAvailableModels([...models.slice(1), { name: 'A', count: 8 }]))
  expect(options()).toEqual(['A', 'pix2pix', 'random'])
})
