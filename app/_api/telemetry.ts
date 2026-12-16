import { basePath } from 'BASE_PATH'
import AppSettings from 'app/_data-models/AppSettings'
import { logToConsole } from 'app/_utils/debugTools'
import { isGenerationId } from 'app/_utils/generationId'

declare global {
  interface Window {
    /** Google Analytics gtag.js, present only when the GA script loaded. */
    gtag?: (command: string, ...args: unknown[]) => void
  }
}

interface Params {
  action: string
  params: any
}

export const trackGaEvent = ({ action, params }: Params) => {
  if (typeof window === 'undefined') {
    return
  }

  if (window.gtag) {
    window.gtag('event', action, params)
  }
}

export const trackEvent = async (obj: any = {}) => {
  const useBeta = AppSettings.get('useBeta')

  if (typeof window === 'undefined') {
    return
  }

  if (useBeta || useBeta === 'userTrue') {
    if (!obj.data) {
      obj.data = {}
    }

    obj.data = { ...obj.data, useBeta }
  }

  // Add artbot_uuid for debugging flow
  obj.data = { ...obj.data, artbot_uuid: AppSettings.get('artbot_uuid') }
  logToConsole({ data: obj, name: 'Telemetry', debugKey: 'DEBUG_TELEMETRY' })
}

// Only the generation ID is needed for safe redelivery. No prompt, account
// identifier or image content goes to the counter.
export async function sendImageCount(generationId: string) {
  // Ignore malformed imported receipts. Never fall back to an unkeyed POST.
  if (!isGenerationId(generationId)) return
  const res = await fetch(`${basePath}/api/telemetry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'IMAGE_RECEIVED_FROM_API', generationId }),
    keepalive: true,
    signal: AbortSignal.timeout(12000)
  })
  // A server with stricter validation can reject one receipt permanently.
  // Only skip that explicit response. Other failures still need redelivery.
  if (res.status === 400 && (await res.json()).status === 'invalid generation')
    return
  if (!res.ok) throw new Error('Image counter unavailable')
  const { status } = await res.json()
  if (status !== 'ok' && status !== 'disabled')
    throw new Error('Missing image count acknowledgement')
}

/**
 * Sends the feedback form. Resolves to whether the message reached the
 * feedback service, so the form only reports success when it did.
 */
export const sendFeedback = async (data: Record<string, unknown>) => {
  // The same extra fields trackEvent adds.
  const useBeta = AppSettings.get('useBeta')
  const extra = {
    ...(useBeta ? { useBeta } : {}),
    artbot_uuid: AppSettings.get('artbot_uuid')
  }

  try {
    const res = await fetch(`${basePath}/api/telemetry`, {
      method: 'POST',
      body: JSON.stringify({
        event: 'FEEDBACK_FORM',
        data: { ...data, ...extra }
      }),
      headers: {
        'Content-Type': 'application/json'
      }
    })
    return res.ok
  } catch (err) {
    return false
  }
}
