import Dexie from 'dexie'
import { sendImageCount } from 'app/_api/telemetry'
import { db } from './dexie'

const name = 'pendingImageCount'
let wake: (() => void) | undefined

// Use an indexed entry in the existing settings store so the receipt commits
// with the new image and its Done card, without a library version change.
export async function queueImageCount(generationId: string) {
  if (!generationId) return
  await db.settings.add({ name, generationId })
  let transaction = Dexie.currentTransaction
  while (transaction?.parent) transaction = transaction.parent
  transaction?.on('complete', () => wake?.())
}

// Drain one at a time outside the gallery transaction. If two tabs deliver
// the same ID, or an acknowledgement is lost, the counter deduplicates it.
export function startImageCountSync() {
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let running = false
  let again = false
  let retryMs = 1000

  function schedule(delay = 0) {
    if (stopped || timer !== undefined) return
    if (running) {
      again = true
      return
    }
    timer = setTimeout(drain, delay)
  }

  async function drain() {
    timer = undefined
    running = true
    let delay = 0
    try {
      const library = db
      while (!stopped && library === db) {
        const receipt = await library.settings.where({ name }).first()
        if (!receipt || stopped || library !== db) break
        await sendImageCount(receipt.generationId)
        if (stopped || library !== db) break
        await library.settings.delete(receipt.id)
        retryMs = 1000
      }
    } catch {
      delay = retryMs
      retryMs = Math.min(retryMs * 2, 60000)
    } finally {
      running = false
      if (delay || again) schedule(delay)
      again = false
    }
  }

  function resume() {
    clearTimeout(timer)
    timer = undefined
    schedule()
  }
  wake = schedule
  window.addEventListener('online', resume)
  schedule()
  return () => {
    stopped = true
    clearTimeout(timer)
    window.removeEventListener('online', resume)
    if (wake === schedule) wake = undefined
  }
}
