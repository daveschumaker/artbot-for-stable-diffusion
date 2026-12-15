import type { CheckImage } from '_types'
import { checkImageStatus } from 'app/_api/checkImageStatus'
import { deletePendingJob } from 'app/_controllers/pendingJobsCache'

// Both the first check after submission and later polls use the single-image
// 404 policy. Batches handle missing requests separately in batchJobs.
export async function checkImageJob(jobId: string): Promise<CheckImage> {
  if (!jobId?.trim()) return { success: false, status: 'Invalid jobId' }
  try {
    const data = await checkImageStatus(jobId)
    if (data.status === 'NOT_FOUND') await deletePendingJob(jobId)
    if (!data.success) return { success: false, status: data.status ?? '' }
    return data
  } catch {
    return { success: false, status: 'SOME_ERROR' }
  }
}
