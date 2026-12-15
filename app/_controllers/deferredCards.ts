import { db } from 'app/_db/dexie'
import type { PendingJob } from 'app/_db/pendingJobs'

export const INITIAL_SIDEBAR_CARDS = 4

// The sidebar and both virtual lists share reads for the same placeholder.
// A retry or a restored library can reuse an id with a different placeholder.
export function createDeferredCards(
  slots: ReadonlyMap<number, PendingJob>,
  onRead: (id: number, row?: PendingJob) => void
) {
  let visibleSidebars = 0
  let order = new Map<number, number>()
  const reads = new WeakMap<PendingJob, Promise<void>>()

  async function read(slot: PendingJob) {
    const library = db
    const row = await library.pending.get(slot.id)
    if (db === library && slots.get(slot.id) === slot) onRead(slot.id, row)
  }

  function loadDoneCard(id: number): Promise<void> {
    const slot = slots.get(id)
    if (!slot) return Promise.resolve()
    const pending = reads.get(slot)
    if (pending) return pending
    const task = read(slot).finally(() => reads.delete(slot))
    reads.set(slot, task)
    return task
  }

  function warmSidebar() {
    if (!visibleSidebars || !slots.size) return
    let count = 0
    for (const id of order.keys()) {
      // A visible card can retry a failed preload.
      void loadDoneCard(id).catch(() => {})
      if (++count === INITIAL_SIDEBAR_CARDS) break
    }
  }

  return {
    loadDoneCard,
    registerQueueSidebar() {
      visibleSidebars++
      warmSidebar()
      return () => {
        visibleSidebars--
      }
    },
    get sidebarCount() {
      return visibleSidebars ? INITIAL_SIDEBAR_CARDS : 0
    },
    setOrder(next: Map<number, number>) {
      order = next
      // The sidebar may have mounted while the index was being read.
      warmSidebar()
    },
    get hasOrder() {
      return order.size > 0
    },
    forget(id: number) {
      order.delete(id)
    },
    compareDoneCards(a: PendingJob, b: PendingJob) {
      const left = order.get(a.id)
      const right = order.get(b.id)
      if (left !== undefined || right !== undefined)
        return (left ?? Infinity) - (right ?? Infinity)
      return (a.timestamp ?? 0) - (b.timestamp ?? 0)
    }
  }
}
