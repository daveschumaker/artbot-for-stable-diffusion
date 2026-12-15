/** @jest-environment ./test-utils/jsdomWithIndexedDb.js */
import 'fake-indexeddb/auto'
import { db } from 'app/_db/dexie'
import { JobStatus } from '_types'
import * as cache from './pendingJobsCache'
import { watchPendingCommits } from './pendingJobsSync'

const postMessage = jest.fn()
const channel = {
  postMessage,
  close: jest.fn(),
  onmessage: null as null | ((message: { data: unknown }) => Promise<void>)
}
const openChannel = jest.fn(() => channel)

beforeEach(async () => {
  await db.open()
  await db.pending.clear()
  Object.defineProperty(globalThis, 'BroadcastChannel', {
    configurable: true,
    value: openChannel
  })
  jest.clearAllMocks()
})

afterEach(() => {
  db.close()
  cache.resetPendingCache()
  jest.restoreAllMocks()
  Reflect.deleteProperty(globalThis, 'BroadcastChannel')
})

it('publishes no pending ids if an outer transaction rolls back', async () => {
  watchPendingCommits()
  await expect(
    db.transaction('rw', db.pending, async () => {
      await db.transaction('rw', db.pending, async () => {
        await db.pending.add({ jobId: 'temporary' })
      })
      throw new Error('Rollback')
    })
  ).rejects.toThrow('Rollback')
  expect(await db.pending.count()).toBe(0)
  expect(postMessage).not.toHaveBeenCalled()
})

it('sends only distinct primary keys once per commit and releases listeners on close', async () => {
  const removed = await db.pending.add({ jobId: 'old' })
  watchPendingCommits()
  watchPendingCommits()
  expect(openChannel).toHaveBeenCalledTimes(1)
  expect(openChannel).toHaveBeenCalledWith('artbot-pending:' + db.name)
  const added = await db.transaction('rw', db.pending, async () => {
    const id = await db.pending.add({ jobId: 'job', prompt: 'private' })
    await db.transaction('rw', db.pending, async () => {
      await db.pending.update(id, { jobStatus: JobStatus.Queued })
      await db.pending.delete(removed)
    })
    expect(postMessage).not.toHaveBeenCalled()
    return id
  })
  expect(postMessage.mock.calls).toEqual([[[added, removed]]])
  db.close()
  expect(channel.close).toHaveBeenCalledTimes(1)
  expect(channel.onmessage).toBeNull()
  await db.open()
  await db.pending.update(added, { jobStatus: JobStatus.Done })
  expect(postMessage).toHaveBeenCalledTimes(1)
  watchPendingCommits()
  await db.pending.delete(added)
  expect(postMessage).toHaveBeenCalledTimes(2)
})

it('preserves deferred cards on rollback and removes them locally even without a channel', async () => {
  openChannel.mockImplementationOnce(() => {
    throw new Error('Blocked')
  })
  const ids = await db.pending.bulkAdd(
    Array.from({ length: 40 }, (_, i) => ({
      jobId: 'done-' + i,
      timestamp: i,
      jobStatus: JobStatus.Done
    })),
    { allKeys: true }
  )
  watchPendingCommits()
  await cache.reconcilePendingJobs()
  const read = cache.createPanelSnapshotReader()
  expect(read().done.every((card) => card.deferred)).toBe(true)
  await expect(
    db.transaction('rw', db.pending, async () => {
      await db.transaction('rw', db.pending, () => db.pending.delete(ids[0]))
      throw new Error('Rollback')
    })
  ).rejects.toThrow('Rollback')
  expect(read().done).toHaveLength(40)
  await db.pending.delete(ids[0])
  expect(read().done).toHaveLength(39)
  expect(postMessage).not.toHaveBeenCalled()
})

it('serializes overlapping refreshes and retries failed ids with the next batch', async () => {
  watchPendingCommits()
  const receive = channel.onmessage!
  const refresh = jest
    .spyOn(cache, 'reconcilePendingJobs')
    .mockResolvedValue(undefined)
  await receive({ data: [1, 'bad'] })
  await receive({ data: null })
  expect(refresh).not.toHaveBeenCalled()
  let release!: () => void
  refresh.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve
      })
  )
  const first = receive({ data: [1, 1] })
  await receive({ data: [1, 2] })
  await receive({ data: [2, 3] })
  expect(refresh).toHaveBeenCalledTimes(1)
  release()
  await first
  expect(refresh.mock.calls).toEqual([[[1]], [[1, 2, 3]]])
  refresh.mockRejectedValueOnce(new Error('Read failed'))
  await receive({ data: [4] })
  await receive({ data: [5] })
  expect(refresh).toHaveBeenLastCalledWith([4, 5])
})
