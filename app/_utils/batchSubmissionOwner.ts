// Recovery must be able to check local claims without importing the network
// and image processing code that owns an active submission.
export const submittingJobIds = new Set<number>()
export const isSubmittingJob = (id: number) => submittingJobIds.has(id)

const prefix = 'ArtBotSubmitting:'
export const submissionLockName = (
  library: string,
  claim: { id: number; jobId: string }
) => prefix + JSON.stringify([library, claim.id, claim.jobId])

// The lock is released by the browser if the owner tab goes away. A visible
// second tab can therefore distinguish a suspended owner from an abandoned POST.
const localOwners = new Set<string>()
export async function withBatchSubmission<T>(
  name: string,
  run: () => Promise<T>
) {
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.locks?.query === 'function'
  ) {
    return navigator.locks.request(name, { ifAvailable: true }, (lock) =>
      lock ? run() : undefined
    )
  }
  // HTTP origins without Web Locks still have IndexedDB's atomic submission
  // claim. Publish a short-lived heartbeat solely for stale-claim detection.
  const key = name + '/' + Math.random().toString(36).slice(2)
  const heartbeat = () => {
    try {
      localStorage.setItem(key, String(Date.now() + 120000))
    } catch {
      /* Storage unavailable. */
    }
  }
  localOwners.add(name)
  heartbeat()
  const timer = setInterval(heartbeat, 20000)
  try {
    return await run()
  } finally {
    clearInterval(timer)
    localOwners.delete(name)
    try {
      localStorage.removeItem(key)
    } catch {
      /* The lease expires. */
    }
  }
}

export async function activeBatchSubmissions() {
  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.locks?.query === 'function'
  ) {
    const snapshot = await navigator.locks.query()
    return new Set(snapshot.held?.map((lock) => lock.name))
  }
  const active = new Set(localOwners)
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue
      if (Number(localStorage.getItem(key)) > Date.now())
        active.add(key.slice(0, key.lastIndexOf('/')))
      else localStorage.removeItem(key)
    }
  } catch {
    /* The current tab still knows its own submissions. */
  }
  return active
}
