import {
  createPanelSnapshotReader,
  pendingJobsRevision
} from 'app/_controllers/pendingJobsCache'
import { useEffect, useState } from 'react'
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
  const [buckets, setBuckets] = useState<any[][]>([[], [], [], [], []])
  useEffect(() => {
    const read = createPanelSnapshotReader()
    let revision = -1
    const refresh = () => {
      if (revision === pendingJobsRevision()) return
      revision = pendingJobsRevision()
      const { done, other } = read()
      other.sort((left, right) => left.id - right.id)
      setBuckets([
        done,
        other.filter((job) => job.jobStatus === JobStatus.Processing),
        other.filter(
          (job) =>
            job.jobStatus === JobStatus.Queued ||
            job.jobStatus === JobStatus.Requested
        ),
        other.filter((job) => job.jobStatus === JobStatus.Waiting),
        other.filter((job) => job.jobStatus === JobStatus.Error)
      ])
    }
    refresh()
    const timer = setInterval(refresh, 250)
    return () => clearInterval(timer)
  }, [])
  return buckets
}
