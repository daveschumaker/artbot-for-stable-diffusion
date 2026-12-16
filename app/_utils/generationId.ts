// Shared by the browser outbox and the telemetry API. An absent key is
// reserved for legacy clients and must never be sent on a retry.
export function isGenerationId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
}
