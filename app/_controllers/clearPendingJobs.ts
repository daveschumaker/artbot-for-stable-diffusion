import { db } from 'app/_db/dexie'
import { removePendingRows, type ClearScope } from 'app/_db/pendingJobs'
import { evictPendingRows } from './pendingJobsCache'

export async function clearPendingJobs(scope: ClearScope) {
  const library = db
  const { removed, batches } = await removePendingRows(scope)
  if (library !== db) return
  evictPendingRows(removed)
  if (!batches.length) return

  // Keep network handlers out of startup cleanup. Recheck each request
  // under its lock in case another tab has started processing it.
  const { cancelPendingJob } = await import('app/_utils/batchJobs')
  if (library !== db) return
  const results = await Promise.allSettled(
    batches.map((job) => cancelPendingJob(job, false, 'queued-only'))
  )
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) throw failed.reason
}
