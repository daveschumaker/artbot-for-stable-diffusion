/** @jest-environment jsdom */
import { act, render } from '@testing-library/react'
import StartupSync, { useStartupReady } from './StartupSync'

let pathname: string
let libraryReady: boolean
jest.mock('next/navigation', () => ({ usePathname: () => pathname }))
jest.mock('./LibraryRecovery', () => ({ useLibraryReady: () => libraryReady }))
jest.mock('next/dynamic', () => () => () => 'sync')

function Page({ ready }: { ready: boolean }) {
  useStartupReady(ready)
  return null
}

const view = (ready = false) => (
  <StartupSync>
    <Page ready={ready} />
  </StartupSync>
)

beforeEach(() => {
  jest.useFakeTimers()
  libraryReady = true
  pathname = '/images'
})

afterEach(() => {
  jest.useRealTimers()
})

it.each(['/images', '/create'])(
  'gives the first local read priority on %s',
  (path) => {
    pathname = path
    const { container, rerender } = render(view())
    expect(container.textContent).toBe('')
    rerender(view(true))
    expect(container.textContent).toBe('sync')
    pathname = path === '/images' ? '/create' : '/images'
    rerender(view())
    expect(container.textContent).toBe('sync')
  }
)

it('bounds the wait for a stalled gallery only after library recovery', () => {
  libraryReady = false
  const { container, rerender } = render(view())
  act(() => jest.advanceTimersByTime(2000))
  expect(container.textContent).toBe('')
  libraryReady = true
  rerender(view())
  act(() => jest.advanceTimersByTime(1499))
  expect(container.textContent).toBe('')
  act(() => jest.advanceTimersByTime(1))
  expect(container.textContent).toBe('sync')
})

it('releases sync immediately when leaving a pending gallery', () => {
  const { container, rerender } = render(view())
  pathname = '/settings'
  rerender(view())
  expect(container.textContent).toBe('sync')
})
