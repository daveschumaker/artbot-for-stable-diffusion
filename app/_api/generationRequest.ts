import { clientHeader, getApiHostServer } from 'app/_utils/appUtils'

// Keep the deadline active through body reads and image decoding. Some
// decoders ignore abort, so also release the queue when the timer fires.
export async function withGenerationDeadline<T>(
  request: (signal: AbortSignal) => Promise<T>,
  timeoutMs = 30000
) {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new DOMException(
        'Generation request timed out',
        'TimeoutError'
      )
      reject(error)
      controller.abort(error)
    }, timeoutMs)
  })
  try {
    return await Promise.race([request(controller.signal), timeout])
  } finally {
    clearTimeout(timer)
  }
}

export function generationRequest(
  path: string,
  {
    method = 'GET',
    headers,
    body
  }: {
    method?: 'GET' | 'POST' | 'DELETE'
    headers?: Record<string, string>
    body?: string
  } = {}
) {
  return withGenerationDeadline(async (signal) => {
    const response = await fetch(
      `${getApiHostServer()}/api/v2/generate/${path}`,
      {
        method,
        signal,
        headers: {
          'Client-Agent': clientHeader(),
          ...(method === 'DELETE'
            ? {}
            : { 'Content-Type': 'application/json' }),
          ...headers
        },
        body
      }
    )
    // POST errors carry validation messages. Polls and cancellations can
    // handle missing jobs or throttling even when the error body is empty.
    const { ok, status } = response
    const data = ok || method === 'POST' ? await response.json() : undefined
    return { ok, status, data }
  })
}
