import 'fake-indexeddb/auto'
import { JobStatus } from '_types'
import { rememberAcknowledgement } from 'app/_utils/batchAcknowledgements'
import {
  claimPendingJobForSubmission,
  recoverBatchSubmissions,
  reserveBatchStatusFetch,
  saveBatchImageAndCard,
  settleBatch
} from './batchTransactions'
import { db } from './dexie'

beforeEach(async () => {
  await Promise.all([db.pending.clear(), db.completed.clear()])
})

afterAll(() => db.close())

describe('submission claims', () => {
  it('records when a job was claimed', async () => {
    const id = await db.pending.add({
      jobId: 'job',
      jobStatus: JobStatus.Waiting
    })
    const before = Date.now()

    await claimPendingJobForSubmission(id, 'job')

    expect((await db.pending.get(id)).requestedAt).toBeGreaterThanOrEqual(
      before
    )
  })

  // A reload or closed tab can leave a job "Requested". Nothing sends or
  // polls it again, so it would sit there for good.
  it('marks abandoned claims as failed, and only those', async () => {
    const minutesAgo = (minutes: number) => Date.now() - minutes * 60 * 1000
    const [abandoned, fromOldVersion, inProgress, queued] =
      await db.pending.bulkAdd(
        [
          {
            jobId: 'a',
            jobStatus: JobStatus.Requested,
            requestedAt: minutesAgo(5)
          },
          // Older versions didn't record a claim time.
          { jobId: 'b', jobStatus: JobStatus.Requested },
          // Another tab is sending this one right now.
          {
            jobId: 'c',
            jobStatus: JobStatus.Requested,
            requestedAt: minutesAgo(0.5)
          },
          { jobId: 'd', jobStatus: JobStatus.Queued }
        ],
        { allKeys: true }
      )

    expect(await recoverBatchSubmissions()).toEqual({
      expired: 2,
      recovered: []
    })

    for (const id of [abandoned, fromOldVersion]) {
      expect(await db.pending.get(id)).toMatchObject({
        jobStatus: JobStatus.Error,
        errorMessage: expect.stringContaining("couldn't confirm")
      })
    }
    expect((await db.pending.get(inProgress)).jobStatus).toBe(
      JobStatus.Requested
    )
    expect((await db.pending.get(queued)).jobStatus).toBe(JobStatus.Queued)
  })

  it('lets only one tab claim a waiting job and rejects stale job ids', async () => {
    const id = await db.pending.add({
      jobId: 'shared-job',
      jobStatus: JobStatus.Waiting
    })
    expect(await claimPendingJobForSubmission(id, 'old-job')).toBeNull()
    const claims = await Promise.all([
      claimPendingJobForSubmission(id, 'shared-job'),
      claimPendingJobForSubmission(id, 'shared-job')
    ])
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect((await db.pending.get(id)).jobStatus).toBe(JobStatus.Requested)
  })
  it('retains an accepted request across a failed write and recovers it only once', async () => {
    const request = {
      jobId: 'temporary',
      requestedAt: 1,
      jobStatus: JobStatus.Requested,
      batchSize: 2
    }
    const id = await db.pending.add(request)
    rememberAcknowledgement(db.name, { ...request, id }, 'accepted')
    const write = jest
      .spyOn(db.pending, 'put')
      .mockRejectedValueOnce(new Error('Storage full'))
    try {
      await expect(recoverBatchSubmissions()).rejects.toThrow('Storage full')
    } finally {
      write.mockRestore()
    }
    expect(await db.pending.get(id)).toMatchObject(request)
    const { recovered, expired } = await recoverBatchSubmissions()
    expect(expired).toBe(0)
    expect(recovered).toEqual([
      expect.objectContaining({
        id,
        jobId: 'accepted',
        jobStatus: JobStatus.Queued
      })
    ])
    expect(await db.pending.toArray()).toEqual(recovered)
    expect(await recoverBatchSubmissions()).toEqual({
      expired: 0,
      recovered: []
    })
  })
})

it('ignores stale polls, downloads and settlement after a retry reuses a row', async () => {
  const current = { jobId: 'new', jobStatus: JobStatus.Queued, batchSize: 2 }
  const id = await db.pending.add(current)
  const stale = { id, jobId: 'old' }
  await expect(
    reserveBatchStatusFetch(id, stale.jobId, 1000)
  ).resolves.toBeUndefined()
  await expect(saveBatchImageAndCard(stale, { jobId: 'late' })).rejects.toThrow(
    'Batch is no longer active'
  )
  await settleBatch(stale)
  expect(await db.completed.count()).toBe(0)
  expect(await db.pending.toArray()).toEqual([{ ...current, id }])
})
