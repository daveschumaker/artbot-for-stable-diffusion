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
  const [read] = useState(() => {
    const snapshot = createPanelSnapshotReader()
    return () => {
      const revision = pendingJobsRevision()
      const { done, other } = snapshot()
      other.sort((left, right) => left.id - right.id)
      const buckets: any[][] = [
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
      return { buckets, revision }
    }
  })
  const [current, setCurrent] = useState(read)
  useEffect(() => {
    let revision = current.revision
    const refresh = () => {
      if (revision === pendingJobsRevision()) return
      const next = read()
      revision = next.revision
      setCurrent(next)
    }
    refresh()
    const timer = setInterval(refresh, 250)
    return () => clearInterval(timer)
  }, [read, current.revision])
  return current.buckets
}
