// Ordinary downloads can be retried without paying for another generation.
// A cancellation receipt is handled separately since it can't be fetched again.
export const DOWNLOAD_RETRY_INTERVAL_MS = 6500
const DOWNLOAD_RETRY_WINDOW_MS = 2 * 60 * 1000

export function canRetryDownload(firstFailureAt: number, now = Date.now()) {
  return now - firstFailureAt < DOWNLOAD_RETRY_WINDOW_MS
}
