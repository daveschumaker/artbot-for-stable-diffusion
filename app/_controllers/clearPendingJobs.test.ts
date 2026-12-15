/** @jest-environment ./test-utils/jsdomWithIndexedDb.js */
import 'fake-indexeddb/auto'
import { JobStatus } from '_types'
import { db } from 'app/_db/dexie'
import { clearPendingJobs } from './clearPendingJobs'
import {
  createPanelSnapshotReader,
  getAllPendingJobs,
  initLoadPendingJobsFromDb,
  pendingJobsRevision,
  resetPendingCache
} from './pendingJobsCache'

const rows = [
  { id: 1, jobId: 'waiting', jobStatus: JobStatus.Waiting },
  { id: 2, jobId: 'queued', jobStatus: JobStatus.Queued },
  {
    id: 3,
    jobId: 'requested',
    jobStatus: JobStatus.Requested,
    requestedAt: Date.now()
  },
  { id: 4, jobId: 'processing', jobStatus: JobStatus.Processing },
  { id: 5, jobId: 'done', jobStatus: JobStatus.Done },
  { id: 6, jobId: 'error', jobStatus: JobStatus.Error }
]

beforeEach(async () => {
  resetPendingCache()
  await db.pending.clear()
})

afterAll(() => db.close())

it.each([
  ['done', [5]],
  ['error', [6]],
  ['pending', [1, 2]],
  ['stale', [2, 5]]
] as const)(
  'clears %s rows from storage and the cache together',
  async (scope, ids) => {
    await db.pending.bulkAdd(rows)
    await initLoadPendingJobsFromDb()
    await clearPendingJobs(scope)
    const expected = rows.filter(
      ({ id }) => !ids.some((removed) => removed === id)
    )
    expect(await db.pending.toArray()).toEqual(expected)
    expect(getAllPendingJobs()).toEqual(expected)
  }
)

it('leaves cards visible if a clear transaction rolls back', async () => {
  await db.pending.bulkAdd(rows)
  await initLoadPendingJobsFromDb()
  const revision = pendingJobsRevision()
  const reject = (id: number) => {
    if (id === 2) throw new Error('Write failed')
  }
  db.pending.hook('deleting', reject)
  try {
    await expect(clearPendingJobs('pending')).rejects.toThrow('Write failed')
  } finally {
    db.pending.hook('deleting').unsubscribe(reject)
  }
  expect(await db.pending.toArray()).toEqual(rows)
  expect(getAllPendingJobs()).toEqual(rows)
  expect(pendingJobsRevision()).toBe(revision)
})

it('clears loaded and deferred Done cards without dropping a retried error', async () => {
  const history = Array.from({ length: 50 }, (_, index) => ({
    id: index + 7,
    jobId: 'done-' + index,
    jobStatus: JobStatus.Done
  }))
  await db.pending.bulkAdd([...rows, ...history])
  await initLoadPendingJobsFromDb()
  const read = createPanelSnapshotReader()
  expect(read().done).toHaveLength(51)
  // Another tab retried the job after this tab loaded the error list.
  await db.pending.update(6, { jobStatus: JobStatus.Waiting })
  await clearPendingJobs('error')
  expect(await db.pending.get(6)).toMatchObject({
    jobStatus: JobStatus.Waiting
  })
  await clearPendingJobs('done')
  expect(read().done).toEqual([])
  expect(await db.pending.count()).toBe(5)
})
