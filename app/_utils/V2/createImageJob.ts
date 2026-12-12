import { createPendingJobs } from '../pendingUtils'
import { expandSubmission } from '../submissionPlan'
import type CreateImageRequest from 'app/_data-models/CreateImageRequest'

export const createImageJob = async (
  newImageRequest: CreateImageRequest
): Promise<{
  status?: string
  success: boolean
  pendingJobArray: CreateImageRequest[]
}> => {
  try {
    const pendingJobArray = expandSubmission(newImageRequest)
    await createPendingJobs(
      pendingJobArray.length ? pendingJobArray : [newImageRequest]
    )

    return { success: true, pendingJobArray }
  } catch (error) {
    return { success: false, status: 'error', pendingJobArray: [] }
  }
}
