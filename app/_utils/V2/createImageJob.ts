import { createPendingJobs } from '../pendingUtils'
import { expandSubmission, SubmissionError } from '../submissionPlan'
import type CreateImageRequest from 'app/_data-models/CreateImageRequest'

export const createImageJob = async (
  newImageRequest: CreateImageRequest
): Promise<{
  status?: string
  message?: string
  success: boolean
  pendingJobArray: CreateImageRequest[]
}> => {
  try {
    const pendingJobArray = expandSubmission(newImageRequest)
    const queued = await createPendingJobs(
      pendingJobArray.length ? pendingJobArray : [newImageRequest]
    )

    if (Array.isArray(queued) && !queued.length)
      throw new SubmissionError('No images to queue. Check your prompt.')
    return { success: true, pendingJobArray }
  } catch (error) {
    return {
      success: false,
      status: 'error',
      message: error instanceof SubmissionError ? error.message : undefined,
      pendingJobArray: []
    }
  }
}
