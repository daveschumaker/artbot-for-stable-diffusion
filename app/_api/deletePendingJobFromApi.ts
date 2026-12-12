import { clientHeader, getApiHostServer } from 'app/_utils/appUtils'

/**
 * Cancels a request on the Horde. `data` is the Horde's final status for the
 * request, including generations that finished before it was cancelled, or
 * null if it couldn't be read.
 */
export const deletePendingJobFromApi = async (
  jobId: string,
  signal?: AbortSignal
): Promise<{ success: boolean; data?: any; status?: number }> => {
  if (!jobId) {
    return {
      success: false
    }
  }

  try {
    const res = await fetch(
      `${getApiHostServer()}/api/v2/generate/status/${jobId}`,
      {
        method: 'DELETE',
        signal,
        headers: {
          'Client-Agent': clientHeader()
        }
      }
    )
    if (!res.ok) return { success: false, status: res.status }
    return { success: true, data: await res.json() }
  } catch (err) {
    console.log(`Warning: Unable to send delete image request. API offline?`)
  }

  return { success: false }
}
