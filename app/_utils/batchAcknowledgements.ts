// A POST can succeed while IndexedDB is locked by a backup or out of space.
// Keep only the returned ID until its pending-row transaction commits.
const prefix = 'ArtBotBatchAcknowledgement:'
export interface BatchClaim {
  id: number
  jobId: string
  requestedAt?: number
  batchSize?: number
  parentJobId?: string
}

const uncommitted = new Map<
  string,
  { claim: BatchClaim; hordeId: string; persisted: boolean }
>()

export const rememberAcknowledgement = (
  library: string,
  claim: BatchClaim,
  hordeId: string
) => {
  const key =
    prefix +
    JSON.stringify([
      library,
      claim.id,
      claim.jobId,
      claim.requestedAt,
      claim.batchSize,
      claim.parentJobId
    ])
  const receipt = { claim, hordeId, persisted: false }
  uncommitted.set(key, receipt)
  try {
    localStorage.setItem(key, hordeId)
    receipt.persisted = true
  } catch {
    // If browser storage is unavailable the current tab can still recover.
  }
  return key
}

// Discover receipts independently of the pending table. The submitting tab can
// close after a backup blocks its write, even if another tab removed the claim.
export const batchAcknowledgements = (library: string) => {
  const keys = new Set(uncommitted.keys())
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(prefix)) keys.add(key)
  } catch {
    /* Memory-only recovery. */
  }
  const receipts = []
  for (const key of keys) {
    try {
      const [name, id, jobId, requestedAt, batchSize, parentJobId] = JSON.parse(
        key.slice(prefix.length)
      )
      if (
        name !== library ||
        !Number.isSafeInteger(id) ||
        typeof jobId !== 'string'
      )
        continue
      const memory = uncommitted.get(key)
      let hordeId = memory?.hordeId
      if (!memory || memory.persisted) {
        try {
          hordeId = localStorage.getItem(key) ?? undefined
          // Another tab may already have committed and consumed this receipt.
          if (!hordeId) uncommitted.delete(key)
        } catch {
          // Use the in-memory receipt when storage cannot be read.
        }
      }
      if (hordeId)
        receipts.push({
          key,
          hordeId,
          claim: memory?.claim ?? {
            id,
            jobId,
            requestedAt,
            batchSize: batchSize || 1,
            parentJobId: parentJobId || jobId
          }
        })
    } catch {
      /* Ignore an unreadable or malformed receipt. */
    }
  }
  return receipts
}

export const forgetAcknowledgement = (key: string) => {
  uncommitted.delete(key)
  try {
    localStorage.removeItem(key)
  } catch {
    // A stale key cannot match a different claim.
  }
}
