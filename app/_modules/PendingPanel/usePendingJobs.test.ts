/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react'
import { JobStatus } from '_types'
import { batchRecoveryLabel } from 'app/_utils/batchRequests'
import {
  createPanelSnapshotReader,
  pendingJobsRevision,
  subscribePendingJobs
} from 'app/_controllers/pendingJobsCache'
import usePendingJobs from './usePendingJobs'

jest.mock('app/_controllers/pendingJobsCache', () => ({
  createPanelSnapshotReader: jest.fn(),
  pendingJobsRevision: jest.fn(),
  subscribePendingJobs: jest.fn()
}))

it('refreshes the mounted panel across cancellation, saving and expiry', () => {
  let notify!: () => void
  const unsubscribe = jest.fn()
  jest.mocked(subscribePendingJobs).mockImplementation((refresh) => {
    notify = refresh
    return unsubscribe
  })
  const read = jest.fn().mockReturnValue({ done: [], other: [] })
  jest.mocked(createPanelSnapshotReader).mockReturnValue(read)
  const { result, unmount } = renderHook(usePendingJobs)
  const row = {
    jobId: 'horde',
    jobStatus: JobStatus.Processing,
    wait_time: 1,
    batchSize: 2
  }
  let revision = 0
  const tick = (changes: object) => {
    jest.mocked(pendingJobsRevision).mockReturnValue(++revision)
    read.mockReturnValue({ done: [], other: [{ ...row, ...changes }] })
    act(notify)
    return result.current.flat()[0]
  }
  try {
    expect(batchRecoveryLabel(tick({}))).toBeUndefined()
    expect(batchRecoveryLabel(tick({ batchCancelRequested: true }))).toBe(
      'Cancelling…'
    )
    expect(
      batchRecoveryLabel(tick({ batchCancelStatus: { generations: [] } }))
    ).toBe('Saving finished images…')
    const expired = tick({
      jobStatus: JobStatus.Error,
      batchCancelRequested: true
    })
    const reads = read.mock.calls.length
    act(notify)
    expect(read).toHaveBeenCalledTimes(reads)
    expect(expired.batchCancelRequested).toBe(true)
    expect(batchRecoveryLabel(expired)).toBeUndefined()
  } finally {
    unmount()
    expect(unsubscribe).toHaveBeenCalled()
  }
})
