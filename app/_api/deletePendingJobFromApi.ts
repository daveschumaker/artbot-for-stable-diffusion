import { generationRequest } from './generationRequest'

/**
 * Cancels a request on the Horde. `data` is the Horde's final status for the
 * request, including generations that finished before it was cancelled, or
 * null if it couldn't be read.
 */
export const deletePendingJobFromApi = async (
  jobId: string
): Promise<{ success: boolean; data?: any; status?: number }> => {
  if (!jobId) {
    return {
      success: false
    }
  }

  try {
    const { ok, status, data } = await generationRequest(`status/${jobId}`, {
      method: 'DELETE'
    })
    return ok ? { success: true, data } : { success: false, status }
  } catch (err) {
    console.log(`Warning: Unable to send delete image request. API offline?`)
  }

  return { success: false }
}
