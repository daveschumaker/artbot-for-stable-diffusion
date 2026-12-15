import { createHash } from 'node:crypto'

require('dotenv').config()

// Prioritize ARTBOT_STATUS_API if available, fall back to STATUS_API
const statusApi = process.env.ARTBOT_STATUS_API || process.env.STATUS_API

// Counts a finished image. The status API keeps the running total that
// /api/status/counter/images reports.
export const updateImageCount = async (generationId?: string) => {
  if (!statusApi) return 'disabled'

  // Older browsers sent unkeyed increments. A distinct event type prevents
  // an old counter from silently counting every retry of a keyed delivery.
  const event = generationId
    ? {
        type: 'image_saved',
        eventId: createHash('sha256').update(generationId).digest('hex')
      }
    : { type: 'image' }
  try {
    const response = await fetch(`${statusApi}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...event, service: 'ArtBot_v1' }),
      signal: AbortSignal.timeout(8000)
    })
    return response.ok ? 'ok' : 'failed'
  } catch {
    return 'failed'
  }
}
