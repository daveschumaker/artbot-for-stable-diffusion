/** @jest-environment ./test-utils/jsdomWithIndexedDb.js */
import 'fake-indexeddb/auto'
import { db } from 'app/_db/dexie'
import {
  subscribePendingJobs,
  createPanelSnapshotReader,
  initLoadPendingJobsFromDb,
  refreshPendingJobFromDb,
  evictPendingRows,
  resetPendingCache,
  deletePendingJob,
  getPendingJob,
  getAllPendingJobs,
  setPendingJob,
  updatePendingJobV2,
  updatePendingJobProperties,
  updatePendingJobId,
  failWaitingSiblingsInCache
} from './pendingJobsCache'
import { JobStatus } from '_types'

const mockJob = {
  id: 1,
  jobId: '123',
  jobStatus: JobStatus.Waiting
}

describe('Pending Jobs Tests', () => {
  beforeEach(async () => {
    resetPendingCache()
    await db.pending.clear()
  })

  it('reuses Done cards through progress and refreshes changed or removed cards', async () => {
    const read = createPanelSnapshotReader()
    setPendingJob({ ...mockJob, jobStatus: JobStatus.Done })
    const initial = read().done
    setPendingJob({
      ...mockJob,
      id: 2,
      jobId: 'two',
      jobStatus: JobStatus.Processing
    })
    expect(read().done).toBe(initial)
    updatePendingJobProperties('two', { jobStatus: JobStatus.Done })
    expect(read().done).toHaveLength(2)
    expect(read().done[0]).toBe(initial[0])
    updatePendingJobProperties('123', { favorited: true })
    expect(read().done[0].favorited).toBe(true)
    await deletePendingJob('123')
    expect(read().done.map((job) => job.jobId)).toEqual(['two'])
  })

  it('initializes pending jobs from DB', async () => {
    await db.pending.add(mockJob)
    await initLoadPendingJobsFromDb()
    expect(getPendingJob('123')).toEqual(mockJob)
  })

  it('notifies the list once per frame and cancels work on unmount', () => {
    jest.useFakeTimers()
    const refresh = jest.fn()
    const unsubscribe = subscribePendingJobs(refresh)
    try {
      setPendingJob(mockJob)
      updatePendingJobProperties(mockJob.jobId, { jobStatus: JobStatus.Done })
      expect(refresh).not.toHaveBeenCalled()
      jest.advanceTimersByTime(20)
      expect(refresh).toHaveBeenCalledTimes(1)
      setPendingJob(mockJob)
      unsubscribe()
      jest.advanceTimersByTime(500)
      expect(refresh).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
      jest.useRealTimers()
    }
  })

  describe('refreshPendingJobFromDb, after another tab claims a job', () => {
    const otherJob = { id: 2, jobId: 'other', jobStatus: JobStatus.Queued }
    let getRow: jest.SpyInstance

    beforeEach(async () => {
      setPendingJob(mockJob)
      setPendingJob(otherJob)
      getRow = jest.spyOn(db.pending, 'get')
    })

    afterEach(() => getRow.mockRestore())

    it('replaces the stale entry with the submitted job', async () => {
      const submitted = {
        ...mockJob,
        jobId: 'horde-job',
        jobStatus: JobStatus.Queued
      }
      getRow.mockResolvedValue(submitted)

      await refreshPendingJobFromDb(mockJob.id, mockJob.jobId)

      expect(getPendingJob('123')).toBeUndefined()
      expect(getPendingJob('horde-job')).toEqual(submitted)
    })

    it('drops a job another tab deleted', async () => {
      getRow.mockResolvedValue(undefined)

      await refreshPendingJobFromDb(mockJob.id, mockJob.jobId)

      expect(getPendingJob('123')).toBeUndefined()
    })

    it('leaves every other job as it is', async () => {
      // An update to another job that lands while the row is being read
      // must survive. Replacing the whole cache used to undo it.
      getRow.mockImplementation(async () => {
        setPendingJob({ ...otherJob, jobStatus: JobStatus.Processing })
        return { ...mockJob, jobStatus: JobStatus.Requested }
      })

      await refreshPendingJobFromDb(mockJob.id, mockJob.jobId)

      expect(getPendingJob('other').jobStatus).toBe(JobStatus.Processing)
      expect(getAllPendingJobs()).toHaveLength(2)
    })

    it('changes nothing if the database read fails', async () => {
      getRow.mockRejectedValue(new Error('Transaction aborted'))

      await refreshPendingJobFromDb(mockJob.id, mockJob.jobId)

      expect(getPendingJob('123')).toEqual(mockJob)
      expect(getAllPendingJobs()).toHaveLength(2)
    })
  })

  it('deletes a specific pending job', async () => {
    await db.pending.add(mockJob)
    setPendingJob(mockJob)
    await deletePendingJob('123')
    expect(getPendingJob('123')).toBeUndefined()
    expect(await db.pending.get(mockJob.id)).toBeUndefined()
  })

  it('evicts only committed row ids even when cached statuses match', () => {
    setPendingJob({ ...mockJob, jobStatus: JobStatus.Processing })
    const other = { id: 2, jobId: 'other', jobStatus: JobStatus.Processing }
    setPendingJob(other)
    evictPendingRows([mockJob.id])
    expect(getAllPendingJobs()).toEqual([other])
  })

  it('sets a new pending job', () => {
    setPendingJob(mockJob)
    expect(getPendingJob('123')).toEqual(mockJob)
  })

  it('isolates nested batch data from the submitting tab and queue readers', () => {
    const generation = { id: 'image-1', seed: '42' }
    setPendingJob({
      ...mockJob,
      batchCancelStatus: { generations: [generation] }
    })
    generation.seed = 'changed'
    const snapshot = createPanelSnapshotReader()()
    snapshot.other[0].batchCancelStatus!.generations![0].seed = 'edited'
    getPendingJob('123').batchCancelStatus!.generations!.pop()

    expect(getPendingJob('123').batchCancelStatus?.generations).toEqual([
      { id: 'image-1', seed: '42' }
    ])
  })

  it('updates a pending job', async () => {
    await db.pending.add(mockJob)
    setPendingJob(mockJob)
    const updatedJob = { ...mockJob, jobStatus: JobStatus.Processing }
    await updatePendingJobV2(updatedJob)
    expect(getPendingJob('123')).toEqual(updatedJob)
    expect(await db.pending.get(mockJob.id)).toEqual(updatedJob)
  })

  it('updates pending job properties', () => {
    setPendingJob(mockJob)
    updatePendingJobProperties('123', { jobStatus: JobStatus.Processing })
    expect(getPendingJob('123')?.jobStatus).toBe(JobStatus.Processing)
  })

  it('updates pending job ID', () => {
    setPendingJob(mockJob)
    updatePendingJobId('123', '456')
    expect(getPendingJob('123')).toBeUndefined()
    expect(getPendingJob('456')).toEqual({ ...mockJob, jobId: '456' })
  })

  it('fails only waiting siblings', () => {
    setPendingJob({ ...mockJob, parentJobId: 'submission' })
    failWaitingSiblingsInCache('submission', 'Error occurred')
    expect(getPendingJob('123')?.jobStatus).toBe(JobStatus.Error)
    expect(getPendingJob('123')?.errorMessage).toBe('Error occurred')
  })
})
