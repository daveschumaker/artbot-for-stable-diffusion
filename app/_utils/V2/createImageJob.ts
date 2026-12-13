import { createPendingJobs } from '../pendingUtils'
import { expandSubmission, SubmissionError } from '../submissionPlan'
import CreateImageRequest from 'app/_data-models/CreateImageRequest'
import type DefaultPromptInput from 'app/_data-models/DefaultPromptInput'
import { logDataForDebugging } from '../debugTools'

// One lazy entry point for the form. Queue planning also uses the request
// constructor, so loading them separately duplicates it in both chunks.
export function createImageJobFromInput(input: DefaultPromptInput) {
  const request = new CreateImageRequest(input)
  logDataForDebugging({
    name: 'index#handle_submit.CreateImageRequest',
    data: request
  })
  return createImageJob(request)
}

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
