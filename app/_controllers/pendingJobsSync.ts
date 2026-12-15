import type { Transaction } from 'dexie'
import { db } from 'app/_db/dexie'
import { forgetDeferredCard, reconcilePendingJobs } from './pendingJobsCache'

function openChannel(name: string) {
  if (typeof BroadcastChannel === 'undefined') return
  try {
    return new BroadcastChannel('artbot-pending:' + name)
  } catch {
    // Focus and primary takeover still reconcile a restricted browser.
    return
  }
}

// Read one snapshot at a time. Changes received during a read form the
// next batch, including repeat updates to the same request.
function receiveChanges(library: typeof db) {
  const dirty = new Set<number>()
  let reading = false
  return async ({ data }: MessageEvent<unknown>) => {
    if (
      library !== db ||
      !Array.isArray(data) ||
      !data.every(Number.isSafeInteger)
    )
      return
    for (const id of data) dirty.add(id)
    if (reading) return
    reading = true
    try {
      while (dirty.size && library === db && watched === library) {
        const ids = [...dirty]
        dirty.clear()
        try {
          await reconcilePendingJobs(ids)
        } catch (error) {
          // Retry with the next notification, including one already queued.
          const queued = dirty.size > 0
          for (const id of ids) dirty.add(id)
          if (typeof window !== 'undefined' && window.DEBUG_PENDING_JOBS)
            console.debug('Queue refresh deferred', error)
          if (!queued) break
        }
      }
    } finally {
      reading = false
    }
  }
}

function trackWrites(library: typeof db, channel?: BroadcastChannel) {
  // Dexie can complete a nested transaction while the outer write can
  // still roll back. Publish only the last change to each key on commit.
  type Change = 'write' | 'delete'
  const changes = new WeakMap<Transaction, Map<number, Change>>()
  function record(tx: Transaction, id: number, change: Change) {
    while (tx.parent) tx = tx.parent
    let keys = changes.get(tx)
    if (!keys) {
      const batch = new Map<number, Change>()
      changes.set(tx, batch)
      tx.on('complete', () => {
        if (library !== db || watched !== library) return
        for (const [key, action] of batch) {
          if (action === 'delete') forgetDeferredCard(key)
        }
        channel?.postMessage([...batch.keys()])
      })
      keys = batch
    }
    keys.set(id, change)
  }

  function creating(
    this: { onsuccess?: (id: number) => void },
    _key: unknown,
    _row: unknown,
    tx: Transaction
  ) {
    this.onsuccess = (id) => record(tx, id, 'write')
  }
  function updating(
    this: { onsuccess?: () => void },
    _changes: unknown,
    id: number,
    _row: unknown,
    tx: Transaction
  ) {
    this.onsuccess = () => record(tx, id, 'write')
  }
  function deleting(
    this: { onsuccess?: () => void },
    id: number,
    _row: unknown,
    tx: Transaction
  ) {
    this.onsuccess = () => record(tx, id, 'delete')
  }
  const table = library.pending
  table.hook('creating', creating)
  table.hook('updating', updating)
  table.hook('deleting', deleting)

  return () => {
    table.hook.creating.unsubscribe(creating)
    table.hook.updating.unsubscribe(updating)
    table.hook.deleting.unsubscribe(deleting)
  }
}

let watched: typeof db | undefined

export function watchPendingCommits() {
  const library = db
  if (watched === library) return
  watched = library
  const channel = openChannel(library.name)
  if (channel) channel.onmessage = receiveChanges(library)
  // Local deletes still have to clear deferred cards without a channel.
  const stopTracking = trackWrites(library, channel)
  function close() {
    if (watched === library) watched = undefined
    stopTracking()
    if (channel) {
      channel.onmessage = null
      channel.close()
    }
    library.on.close.unsubscribe(close)
  }
  library.on('close', close)
}
