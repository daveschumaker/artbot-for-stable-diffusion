/** @jest-environment ./test-utils/jsdomWithIndexedDb.js */
import 'fake-indexeddb/auto'
import { isAppActive } from 'app/_utils/appUtils'
import { initializePrimaryWindowOnLoad } from 'app/_utils/primaryWindow'
import { resetPendingCache } from './pendingJobsCache'
import { startPendingScheduler } from './pendingJobsScheduler'

jest.mock('app/_utils/appUtils', () => ({ isAppActive: jest.fn() }))

const active = jest.mocked(isAppActive)
const tasks = {
  work: jest.fn(() => ({ waiting: false, processing: false })),
  submit: jest.fn(async () => {}),
  poll: jest.fn(async () => {}),
  reconcile: jest.fn(async () => {}),
  recover: jest.fn(async () => {}),
  onError: jest.fn()
}
const advance = (ms: number) => jest.advanceTimersByTimeAsync(ms)
let stop: () => void

beforeEach(() => {
  jest.useFakeTimers()
  jest.clearAllMocks()
  tasks.work.mockReturnValue({ waiting: false, processing: false })
  active.mockReturnValue(true)
  stop = startPendingScheduler(tasks)
})

afterEach(() => {
  stop()
  jest.useRealTimers()
})

it('sleeps between recovery checks while idle and wakes without an animation frame', async () => {
  await advance(9999)
  expect(tasks.work).toHaveBeenCalledTimes(1)
  expect(tasks.recover).not.toHaveBeenCalled()
  await advance(1)
  expect(tasks.recover).toHaveBeenCalledTimes(1)
  expect(tasks.submit).not.toHaveBeenCalled()
  expect(tasks.poll).not.toHaveBeenCalled()
  tasks.work.mockReturnValue({ waiting: true, processing: false })
  resetPendingCache()
  resetPendingCache()
  await advance(2)
  expect(tasks.submit).toHaveBeenCalledTimes(1)
  expect(tasks.poll).not.toHaveBeenCalled()
})

it('preserves submission spacing during a slow poll and starts the poll delay after the pass', async () => {
  tasks.work.mockReturnValue({ waiting: true, processing: true })
  let finish!: () => void
  tasks.poll.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
  )
  await advance(100)
  resetPendingCache()
  await advance(999)
  expect(tasks.submit).toHaveBeenCalledTimes(1)
  await advance(1101)
  expect(tasks.submit).toHaveBeenCalledTimes(3)
  expect(tasks.poll).toHaveBeenCalledTimes(1)
  finish()
  await advance(1499)
  expect(tasks.poll).toHaveBeenCalledTimes(1)
  await advance(1)
  expect(tasks.poll).toHaveBeenCalledTimes(2)
})

it('keeps polling when the system clock moves backwards', async () => {
  tasks.work.mockReturnValue({ waiting: false, processing: true })
  await advance(100)
  expect(tasks.poll).toHaveBeenCalledTimes(1)
  jest.setSystemTime(Date.now() - 90000)
  await advance(1400)
  expect(tasks.poll).toHaveBeenCalledTimes(2)
})

it('reconciles on takeover and retries a failed read without polling the idle queue', async () => {
  await advance(0)
  tasks.reconcile.mockRejectedValueOnce(new Error('blocked'))
  localStorage.clear()
  const release = initializePrimaryWindowOnLoad()
  try {
    await advance(4999)
    expect(tasks.reconcile).toHaveBeenCalledTimes(1)
    expect(tasks.onError).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(tasks.reconcile).toHaveBeenCalledTimes(2)
    expect(tasks.poll).not.toHaveBeenCalled()
  } finally {
    release()
    localStorage.clear()
  }
})

it('holds work while inactive and refreshes on focus before dispatching', async () => {
  active.mockReturnValue(false)
  tasks.work.mockReturnValue({ waiting: true, processing: true })
  await advance(11000)
  expect(tasks.submit).not.toHaveBeenCalled()
  expect(tasks.poll).not.toHaveBeenCalled()
  expect(tasks.recover).not.toHaveBeenCalled()
  active.mockReturnValue(true)
  window.dispatchEvent(new Event('focus'))
  await advance(0)
  expect(tasks.reconcile.mock.invocationCallOrder[0]).toBeLessThan(
    tasks.submit.mock.invocationCallOrder[0]
  )
  expect(tasks.recover).toHaveBeenCalledTimes(1)
  expect(tasks.poll).toHaveBeenCalledTimes(1)
})

it('removes listeners and cannot restart when a pending refresh finishes after stop', async () => {
  let finish!: () => void
  tasks.reconcile.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
  )
  window.dispatchEvent(new Event('focus'))
  await advance(0)
  stop()
  finish()
  window.dispatchEvent(new Event('focus'))
  resetPendingCache()
  await advance(30000)
  expect(tasks.reconcile).toHaveBeenCalledTimes(1)
  expect(tasks.work).not.toHaveBeenCalled()
  expect(jest.getTimerCount()).toBe(0)
})
