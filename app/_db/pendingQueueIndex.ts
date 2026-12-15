import type { Table } from 'dexie'
import { JobStatus } from '_types'
import { db } from './dexie'
import type { PendingJob } from './pendingJobs'

const EAGER_DONE_LIMIT = 24

// Select keys and read their rows in the same transaction. Cross-tab
// notifications already have the keys, so they skip the index scan.
export async function readPendingQueue(
  cached: ReadonlyMap<number, PendingJob>,
  sidebarCount: number,
  changed?: number[]
) {
  const library = db
  const snapshot = await library.transaction('r', library.pending, async () => {
    const table: Table<PendingJob, number> = library.pending
    const { ids, index } = changed
      ? { ids: changed, index: undefined }
      : await readIndex(table, cached, sidebarCount)
    return { index, ids, rows: await table.bulkGet(ids) }
  })
  if (db === library) return snapshot
}

async function readIndex(
  table: Table<PendingJob, number>,
  cached: ReadonlyMap<number, PendingJob>,
  sidebarCount: number
) {
  const [keys, finished] = await Promise.all([
    table.toCollection().primaryKeys(),
    table.where('jobStatus').equals(JobStatus.Done).primaryKeys()
  ])
  const done = new Set(finished)
  const sparse = done.size > EAGER_DONE_LIMIT
  const ids = keys.filter((id) => {
    if (!done.has(id)) return true
    const row = cached.get(id)
    return !sparse && (row?.jobStatus !== JobStatus.Done || row.deferred)
  })

  // Preserve historical order even after a placeholder becomes a full card.
  const order = new Map<number, number>()
  if (sparse) {
    const chronological = await table.orderBy('timestamp').primaryKeys()
    for (const id of chronological) {
      if (!done.has(id)) continue
      order.set(id, order.size)
      if (order.size <= sidebarCount && !cached.has(id)) {
        ids.push(id)
        done.delete(id)
      }
    }
  }
  const deferred = sparse ? done : []
  return { ids, index: { keys: new Set(keys), order, deferred } }
}
