/** @jest-environment ./test-utils/jsdomWithIndexedDb.js */
import 'fake-indexeddb/auto'
import { JobStatus } from '_types'
import { db } from 'app/_db/dexie'
import {
  compareDoneCards,
  createPanelSnapshotReader,
  evictPendingRows,
  getActivePendingJobs,
  getAllPendingJobs,
  getPendingJob,
  initLoadPendingJobsFromDb,
  loadDoneCard,
  reconcilePendingJobs,
  registerQueueSidebar,
  resetPendingCache,
  setPendingJob
} from './pendingJobsCache'

const mockJob = { id: 1, jobId: 'waiting', jobStatus: JobStatus.Waiting }

function finishedCards(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 2,
    jobId: 'done-' + index,
    timestamp: count - index,
    jobStatus: JobStatus.Done,
    thumbnail: 'expensive'
  }))
}

beforeEach(async () => {
  resetPendingCache()
  await db.pending.clear()
})

afterAll(() => db.close())

it('reads only the first four chronological cards alongside active jobs for a mounted sidebar', async () => {
  const history = finishedCards(100)
  await db.pending.bulkAdd([mockJob, ...history])
  const close = registerQueueSidebar()
  const bulkGet = jest.spyOn(db.pending, 'bulkGet')
  try {
    await initLoadPendingJobsFromDb()
    expect(bulkGet).toHaveBeenCalledTimes(1)
    expect(bulkGet).toHaveBeenCalledWith([1, 101, 100, 99, 98])
    expect(getActivePendingJobs()).toEqual([mockJob])
    const cards = createPanelSnapshotReader()().done.sort(compareDoneCards)
    expect(cards).toHaveLength(100)
    expect(cards.slice(0, 4)).toEqual(history.slice(-4).reverse())
    expect(cards.slice(4).every((card) => card.deferred)).toBe(true)
    await reconcilePendingJobs()
    expect(bulkGet).toHaveBeenLastCalledWith([1])
  } finally {
    bulkGet.mockRestore()
    close()
  }
})

it('warms the sidebar if it mounts while the initial bulk read is in flight', async () => {
  const history = finishedCards(25)
  await db.pending.bulkAdd([mockJob, ...history])
  let close: (() => void) | undefined
  const bulkGet = db.pending.bulkGet.bind(db.pending)
  const scan = jest
    .spyOn(db.pending, 'bulkGet')
    .mockImplementationOnce((ids) => {
      close = registerQueueSidebar()
      return bulkGet(ids)
    })
  const reads = jest.spyOn(db.pending, 'get')
  try {
    await initLoadPendingJobsFromDb()
    expect(reads.mock.calls).toEqual([[26], [25], [24], [23]])
    await Promise.all([26, 25, 24, 23].map(loadDoneCard))
    expect(reads).toHaveBeenCalledTimes(4)
    expect(getAllPendingJobs(JobStatus.Done)).toHaveLength(4)
  } finally {
    close?.()
    scan.mockRestore()
    reads.mockRestore()
  }
})

it('loads active requests and only the visible history on startup and takeover', async () => {
  const history = finishedCards(100)
  await db.pending.bulkAdd([mockJob, ...history])
  const decoded: number[] = []
  const record = (row: any) => {
    if (row?.jobStatus === JobStatus.Done) decoded.push(row.id)
    return row
  }
  db.pending.hook('reading', record)
  try {
    await initLoadPendingJobsFromDb()
    await reconcilePendingJobs()
    expect(getActivePendingJobs()).toEqual([mockJob])
    expect(decoded).toEqual([])
    const read = createPanelSnapshotReader()
    expect(read().done).toHaveLength(100)
    const first = [...read().done].sort(compareDoneCards)[0]
    expect(first.id).toBe(101)
    await Promise.all([loadDoneCard(first.id), loadDoneCard(first.id)])
    await reconcilePendingJobs()
    expect(decoded).toEqual([101])
    expect(getPendingJob('done-99')).toEqual(history[99])
    expect(read().done).toHaveLength(100)

    await db.pending.delete(2)
    await reconcilePendingJobs([2])
    expect(read().done).toHaveLength(99)
    const late = loadDoneCard(3)
    evictPendingRows(history.map((card) => card.id))
    await late
    expect(read().done).toEqual([])
    expect(getActivePendingJobs()).toEqual([mockJob])
  } finally {
    db.pending.hook('reading').unsubscribe(record)
  }
})

it('loads the remaining placeholders when history shrinks to one screen', async () => {
  const history = finishedCards(25)
  await db.pending.bulkAdd(history)
  const read = createPanelSnapshotReader()
  await reconcilePendingJobs()
  expect(read().done.filter((card) => card.deferred)).toHaveLength(25)
  await db.pending.delete(history[0].id)
  await reconcilePendingJobs()
  expect(read().done).toEqual(history.slice(1))
})

it('shares failed reads, allows retry and ignores a result superseded by a newer card', async () => {
  const history = finishedCards(25)
  await db.pending.bulkAdd(history)
  await reconcilePendingJobs()
  const first = history[0]
  const get = jest
    .spyOn(db.pending, 'get')
    .mockRejectedValueOnce(new Error('Read failed'))
  try {
    const request = loadDoneCard(first.id)
    expect(loadDoneCard(first.id)).toBe(request)
    await expect(request).rejects.toThrow('Read failed')
    expect(get).toHaveBeenCalledTimes(1)
    await loadDoneCard(first.id)
    expect(getPendingJob(first.jobId)).toEqual(first)
    const second = history[1]
    const late = loadDoneCard(second.id)
    const updated = { ...second, favorited: true }
    setPendingJob(updated)
    await late
    expect(getPendingJob(second.jobId)).toEqual(updated)
  } finally {
    get.mockRestore()
  }
})
