/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react'
import { JobStatus } from '_types'
import { batchRecoveryLabel } from 'app/_utils/batchRequests'
import {
  getAllPendingJobs,
  pendingJobsRevision
} from 'app/_controllers/pendingJobsCache'
import usePendingJobs from './usePendingJobs'

jest.mock('app/_controllers/pendingJobsCache', () => ({
  getAllPendingJobs: jest.fn(),
  pendingJobsRevision: jest.fn()
}))

it('refreshes the mounted panel across cancellation, saving and expiry', () => {
  jest.useFakeTimers()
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
    jest.mocked(getAllPendingJobs).mockReturnValue([{ ...row, ...changes }])
    act(() => {
      jest.advanceTimersByTime(250)
    })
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
    const reads = jest.mocked(getAllPendingJobs).mock.calls.length
    act(() => {
      jest.advanceTimersByTime(1000)
    })
    expect(getAllPendingJobs).toHaveBeenCalledTimes(reads)
    expect(expired.batchCancelRequested).toBe(true)
    expect(batchRecoveryLabel(expired)).toBeUndefined()
  } finally {
    unmount()
    jest.useRealTimers()
  }
})
