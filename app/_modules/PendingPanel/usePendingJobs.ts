import {
  createPanelSnapshotReader,
  pendingJobsRevision,
  subscribePendingJobs
} from 'app/_controllers/pendingJobsCache'
import { useState, useSyncExternalStore } from 'react'
import { JobStatus } from '_types'

export function filterPendingBuckets(
  filter: string,
  [done, processing, queued, waiting, error]: any[][]
) {
  switch (filter) {
    case 'processing':
      return [...processing, ...queued]
    case 'waiting':
      return waiting
    case 'error':
      return error
    case 'done':
      return done
    default:
      return [...done, ...processing, ...queued, ...waiting, ...error]
  }
}

export default function usePendingJobs() {
  const [read] = useState(() => {
    const snapshot = createPanelSnapshotReader()
    let lastRevision: number | undefined
    let buckets: any[][]
    return () => {
      const revision = pendingJobsRevision()
      if (buckets && revision === lastRevision) return buckets
      const { done, other } = snapshot()
      other.sort((left, right) => left.id - right.id)
      buckets = [
        done,
        other.filter((job) => job.jobStatus === JobStatus.Processing),
        other.filter(
          (job) =>
            job.jobStatus === JobStatus.Queued ||
            job.jobStatus === JobStatus.Requested
        ),
        other.filter((job) => job.jobStatus === JobStatus.Waiting),
        other.filter((job) => job.jobStatus === JobStatus.Error)
      ]
      lastRevision = revision
      return buckets
    }
  })
  return useSyncExternalStore(subscribePendingJobs, read, read)
}
