// A POST can succeed while IndexedDB is locked by a backup or out of space.
// Keep only the returned ID until its pending-row transaction commits.
const uncommitted = new Map<string, string>()

export const acknowledgementKey = (
  library: string,
  claim: { id: number; jobId: string; requestedAt?: number }
) =>
  'ArtBotBatchAcknowledgement:' +
  JSON.stringify([library, claim.id, claim.jobId, claim.requestedAt])

export const rememberAcknowledgement = (key: string, hordeId: string) => {
  uncommitted.set(key, hordeId)
  try {
    localStorage.setItem(key, hordeId)
  } catch {
    // If browser storage is unavailable the current tab can still recover.
  }
}

export const readAcknowledgement = (key: string) => {
  try {
    return uncommitted.get(key) ?? localStorage.getItem(key)
  } catch {
    return uncommitted.get(key)
  }
}

export const forgetAcknowledgement = (key: string) => {
  uncommitted.delete(key)
  try {
    localStorage.removeItem(key)
  } catch {
    // A stale key cannot match a different claim.
  }
}
