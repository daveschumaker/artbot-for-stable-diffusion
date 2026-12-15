import 'fake-indexeddb/auto'
import { JobStatus } from '_types'
import { db } from './dexie'
import {
  addPendingJobToDexie,
  allPendingJobs,
  deleteInvalidPendingJobs,
  deletePendingJobFromDb,
  getPendingJobDetails,
  pendingCount
} from './pendingJobs'

const jobIds = (rows: Array<{ jobId: string }> = []) =>
  rows.map((row) => row.jobId)

const seedPending = async (statuses: Array<JobStatus | undefined>) => {
  await db.pending.bulkAdd(
    statuses.map((jobStatus, index) => ({
      jobId: `job-${index}`,
      timestamp: index,
      jobStatus
    }))
  )
}

const remainingPendingStatuses = async () =>
  (await db.pending.toArray()).map((job: any) => job.jobStatus)

beforeEach(async () => {
  await db.pending.clear()
})

afterAll(() => db.close())

describe('pending jobs', () => {
  it('adds a new job without carrying over its table id', async () => {
    await addPendingJobToDexie({ id: 999, jobId: 'new' } as any)

    const stored = await getPendingJobDetails('new')
    expect(stored.id).not.toBe(999)
    expect(await pendingCount()).toBe(1)
  })

  it('replaces an existing job', async () => {
    const id = await addPendingJobToDexie({
      jobId: 'same',
      prompt: 'first'
    } as any)

    await addPendingJobToDexie({ id, jobId: 'same', prompt: 'second' } as any)

    expect(await pendingCount()).toBe(1)
    expect((await getPendingJobDetails('same')).prompt).toBe('second')
  })

  it('lists all jobs in insertion order', async () => {
    await seedPending([JobStatus.Waiting, JobStatus.Queued])
    expect(jobIds(await allPendingJobs())).toEqual(['job-0', 'job-1'])
  })

  it('filters jobs by status', async () => {
    await seedPending([JobStatus.Waiting, JobStatus.Queued])
    expect(jobIds(await allPendingJobs(JobStatus.Queued))).toEqual(['job-1'])
  })

  it('checks a populated queue without reading valid card bodies', async () => {
    await seedPending(Array(40).fill(JobStatus.Done))
    const read = jest.fn((row) => row)
    db.pending.hook('reading', read)
    try {
      await deleteInvalidPendingJobs()
      expect(read).not.toHaveBeenCalled()
      await db.pending.bulkAdd([
        { jobId: 'empty', jobStatus: '' },
        { jobId: 'missing' }
      ])
      await deleteInvalidPendingJobs()
      expect(await pendingCount()).toBe(40)
      expect(read.mock.calls.every(([row]) => !row.jobStatus)).toBe(true)
    } finally {
      db.pending.hook('reading').unsubscribe(read)
    }
  })

  it('deletes jobs that have no status', async () => {
    await seedPending([undefined, JobStatus.Queued])
    await deleteInvalidPendingJobs()
    expect(await remainingPendingStatuses()).toEqual([JobStatus.Queued])
  })

  it('deletes one job by job id', async () => {
    await seedPending([JobStatus.Waiting, JobStatus.Waiting])
    await deletePendingJobFromDb('job-0')
    expect(jobIds(await allPendingJobs())).toEqual(['job-1'])
  })
})
