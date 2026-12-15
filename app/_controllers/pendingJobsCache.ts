import { restoredJobsPaused } from 'app/_backup/platform'
import { db } from 'app/_db/dexie'
import { recoverBatchSubmissions } from 'app/_db/batchTransactions'
import Dexie, { type Transaction } from 'dexie'
/**
 * pendingJobsCache
 *
 * Keep active requests available to the scheduler. Large histories start as
 * primary keys only. The two virtual lists request cards as they enter view.
 */

import { JobStatus } from '_types'
import {
  allPendingJobs,
  deletePendingJobFromDb,
  getPendingJobById,
  updatePendingJobInDexie
} from 'app/_db/pendingJobs'

declare global {
  interface Window {
    DEBUG_PENDING_JOBS?: boolean
    DEBUG_PENDING_CACHE?: () => Promise<void>
  }
}

interface IPendingJob {
  batchCancelStatus?: import('app/_utils/batchState').HordeStatus
  parentJobId?: string
  id: number
  timestamp?: number
  deferred?: true
  jobId?: string | undefined
  errorMessage?: string
  jobStatus: JobStatus
  favorited?: boolean
}

interface IPendingJobs {
  [key: string]: IPendingJob
}

let pendingJobs: IPendingJobs = {}
let revision = 0
export const pendingJobsRevision = () => revision

const subscribers = new Set<() => void>()
let frame: number | undefined

export function subscribePendingJobs(refresh: () => void) {
  subscribers.add(refresh)
  return () => {
    subscribers.delete(refresh)
    if (!subscribers.size && frame !== undefined) {
      cancelAnimationFrame(frame)
      frame = undefined
    }
  }
}

// A reconciliation can change thousands of slots. Notify mounted lists once
// per frame, after all synchronous mutations have finished.
function markChanged() {
  revision++
  if (!subscribers.size || frame !== undefined) return
  frame = requestAnimationFrame(() => {
    frame = undefined
    subscribers.forEach((refresh) => refresh())
  })
}

const EAGER_DONE_LIMIT = 24
export const INITIAL_SIDEBAR_CARDS = 4
let visibleSidebars = 0
const deferred = new Map<number, IPendingJob>()
let timestampOrder = new Map<number, number>()

// Both indexes can return just the numeric primary keys without decoding
// thumbnails, source images, or masks. Small queues fit in one screenful.
async function readQueueIndex(library: typeof db) {
  const table = library.pending
  const [keys, done]: [number[], number[]] = await Promise.all([
    table.toCollection().primaryKeys(),
    table.where('jobStatus').equals(JobStatus.Done).primaryKeys()
  ])
  const sparse = done.length > EAGER_DONE_LIMIT
  const byTime: number[] = sparse
    ? await table.orderBy('timestamp').primaryKeys()
    : []
  return { keys, done: new Set(done), sparse, byTime }
}

export function compareDoneCards(a: IPendingJob, b: IPendingJob) {
  // Later completions follow historical cards. Keep the original index
  // position as each placeholder is replaced by its full row.
  const left = timestampOrder.get(a.id)
  const right = timestampOrder.get(b.id)
  if (left !== undefined || right !== undefined)
    return (left ?? Infinity) - (right ?? Infinity)
  return (a.timestamp ?? 0) - (b.timestamp ?? 0)
}

// A suspended tab can miss notifications. Takeover and startup use the same
// key scan so neither path accidentally fetches every historical image.
export async function reconcilePendingJobs(changed?: number[]) {
  const library = db
  const before = new Map(Object.values(pendingJobs).map((row) => [row.id, row]))
  const slots = changed
    ? new Map(changed.map((id) => [id, deferred.get(id)]))
    : new Map(deferred)
  const snapshot = await library.transaction('r', library.pending, async () => {
    const index = changed ? null : await readQueueIndex(library)
    const ids = index
      ? index.keys.filter(
          (id) =>
            !index.done.has(id) ||
            (!index.sparse && before.get(id)?.jobStatus !== JobStatus.Done)
        )
      : changed ?? []
    // On cold desktop visits the sidebar can mount before the index exists.
    // Include its leading cards in the active-job read, in display order.
    if (index?.sparse && visibleSidebars) {
      let count = 0
      for (const id of index.byTime) {
        if (!index.done.has(id)) continue
        if (!before.has(id) && !slots.has(id)) ids.push(id)
        if (++count === INITIAL_SIDEBAR_CARDS) break
      }
    }
    const rows: (IPendingJob | undefined)[] = await library.pending.bulkGet(ids)
    return { index, ids, rows }
  })
  if (db !== library) return
  const { index, ids, rows } = snapshot
  const now = new Map(Object.values(pendingJobs).map((row) => [row.id, row]))
  const unchanged = (id: number) =>
    before.get(id) === now.get(id) && slots.get(id) === deferred.get(id)
  const apply = (id: number, row?: IPendingJob) => {
    if (!unchanged(id)) return
    const old = before.get(id)
    if (deferred.delete(id)) markChanged()
    if (old?.jobId && old.jobId !== row?.jobId) {
      delete pendingJobs[old.jobId]
      markChanged()
    }
    if (row?.jobId) refreshPolledBatch(row)
  }

  if (index) {
    const current = new Set(index.keys)
    for (const id of before.keys()) if (!current.has(id)) apply(id)
    for (const id of slots.keys()) if (!current.has(id)) apply(id)
    timestampOrder = new Map(
      index.byTime
        .filter((id) => index.done.has(id))
        .map((id, rank) => [id, rank])
    )
    if (index.sparse) {
      const fetched = new Set(ids)
      for (const id of index.done) {
        if (fetched.has(id) || !unchanged(id) || deferred.has(id)) continue
        const old = before.get(id)
        if (old?.jobStatus === JobStatus.Done) continue
        if (old?.jobId) delete pendingJobs[old.jobId]
        deferred.set(id, { id, jobStatus: JobStatus.Done, deferred: true })
        markChanged()
      }
    }
  }
  ids.forEach((id, i) => apply(id, rows[i]))
}

// If the sidebar mounts after the scan, warm the same cards while the list
// mounts. Visible rows share these reads and can retry failed requests.
export function registerQueueSidebar() {
  visibleSidebars++
  primeDoneCards()
  return () => {
    visibleSidebars--
  }
}

function primeDoneCards() {
  if (!deferred.size) return
  let count = 0
  for (const id of timestampOrder.keys()) {
    void loadDoneCard(id).catch(() => {})
    if (++count === INITIAL_SIDEBAR_CARDS) break
  }
}

// The list can reach a card while its initial read is still pending.
const cardReads = new WeakMap<IPendingJob, Promise<void>>()

export function loadDoneCard(id: number): Promise<void> {
  const slot = deferred.get(id)
  if (!slot) return Promise.resolve()
  const reading = cardReads.get(slot)
  if (reading) return reading
  const task = readDoneCard(id, slot).finally(() => cardReads.delete(slot))
  cardReads.set(slot, task)
  return task
}

// A late read must never resurrect a cleared card or overwrite a newer commit.
async function readDoneCard(id: number, slot: IPendingJob) {
  const library = db
  const row = await library.pending.get(id)
  if (library !== db || deferred.get(id) !== slot) return
  deferred.delete(id)
  if (row?.jobId) setPendingJob(row)
  else markChanged()
}

// Send only changed primary keys, once the entire transaction has committed.
export function watchPendingCommits() {
  const library = db
  // Gallery deletions can target a card whose jobId has never been loaded.
  library.pending.hook(
    'deleting',
    (id: number, _row: unknown, tx: Transaction) => {
      if (deferred.has(id))
        tx.on('complete', () => {
          if (library === db && deferred.delete(id)) markChanged()
        })
    }
  )
  if (typeof BroadcastChannel === 'undefined') return
  let channel: BroadcastChannel
  try {
    channel = new BroadcastChannel('artbot-pending:' + library.name)
  } catch {
    // Focus and primary takeover still reconcile a restricted browser.
    return
  }
  const transactions = new WeakMap<Transaction, Set<number>>()
  function record(tx: Transaction, id: number) {
    let keys = transactions.get(tx)
    if (!keys) {
      const changed = new Set<number>()
      transactions.set(tx, changed)
      tx.on('complete', () => channel.postMessage([...changed]))
      keys = changed
    }
    keys.add(id)
  }
  library.pending.hook(
    'creating',
    function (
      this: { onsuccess?: (id: number) => void },
      _key: unknown,
      _item: unknown,
      tx: Transaction
    ) {
      this.onsuccess = (id) => record(tx, id)
    }
  )
  library.pending.hook(
    'updating',
    (_changes: unknown, id: number, _item: unknown, tx: Transaction) =>
      record(tx, id)
  )
  library.pending.hook(
    'deleting',
    (id: number, _item: unknown, tx: Transaction) => record(tx, id)
  )
  // A burst of per-image commits can touch the same request repeatedly.
  // Serialize reads so an earlier snapshot cannot hide the final update.
  const dirty = new Set<number>()
  let reading = false
  channel.onmessage = async ({ data }) => {
    if (
      library === db &&
      Array.isArray(data) &&
      data.every(Number.isSafeInteger)
    ) {
      for (const id of data) dirty.add(id)
      if (reading) return
      reading = true
      try {
        while (dirty.size && library === db) {
          const ids = [...dirty]
          dirty.clear()
          await reconcilePendingJobs(ids)
        }
      } catch (error) {
        logDebug('Queue refresh deferred', error)
      } finally {
        reading = false
      }
    }
  }
}

const logDebug = (message: string, obj?: any) => {
  if (typeof window !== 'undefined' && window.DEBUG_PENDING_JOBS) {
    if (obj) {
      console.log(`pendingJobsCache: ${message}`)
      console.log(obj)
    } else {
      console.log(`pendingJobsCache: ${message}`)
    }
  }
}

const DEBUG_PENDING_CACHE = async () => {
  if (typeof window === 'undefined') {
    return
  }

  const jobs = await allPendingJobs()
  console.log('\n-- pendingJobs IndexedDb table:')
  console.log(jobs)

  logDebug('-- pendingJobs cache', pendingJobs)
  logDebug('-- pendingJobs IndexedDb table', jobs)
}

export async function recoverPendingSubmissions(
  isSubmitting?: (id: number) => boolean
) {
  const { recovered } = await recoverBatchSubmissions(isSubmitting)
  for (const row of recovered) setPendingJob(row)
}

export const initLoadPendingJobsFromDb = async () => {
  if (typeof window !== 'undefined') {
    window.DEBUG_PENDING_CACHE = DEBUG_PENDING_CACHE
  }

  // Before loading, so the cache never shows these as still in progress.
  try {
    if (!restoredJobsPaused()) await recoverPendingSubmissions()
  } catch (err) {
    logDebug('Submission recovery failed', err)
  }

  await reconcilePendingJobs()
  markChanged()
}

/**
 * Refreshes one job from the database, for example after another tab claimed
 * it. Only this job's entry changes: replacing the whole cache could undo
 * updates that land while the database is being read. If the read fails,
 * the cache is left as it is.
 */
export const refreshPendingJobFromDb = async (
  id: number,
  cachedJobId: string
) => {
  let row: IPendingJob | undefined
  try {
    row = await getPendingJobById(id)
  } catch (err) {
    logDebug('refreshPendingJobFromDb failed', err)
    return
  }

  markChanged()
  if (cachedJobId && (!row || row.jobId !== cachedJobId)) {
    delete pendingJobs[cachedJobId]
  }
  deferred.delete(id)
  if (row?.jobId) {
    pendingJobs[row.jobId] = Dexie.deepClone(row)
  }
}

// Clear only the primary keys removed by the committed transaction. A card
// may still be a placeholder, or another tab may have changed its jobId.
export function evictPendingRows(ids: number[]) {
  if (!ids.length) return
  const removed = new Set(ids)
  for (const id of removed) {
    deferred.delete(id)
    timestampOrder.delete(id)
  }
  for (const [key, job] of Object.entries(pendingJobs)) {
    if (removed.has(job.id)) delete pendingJobs[key]
  }
  markChanged()
}

export function resetPendingCache() {
  deferred.clear()
  timestampOrder.clear()
  pendingJobs = {}
  markChanged()
}

export const deletePendingJob = async (jobId: string) => {
  markChanged()
  delete pendingJobs[jobId]
  await deletePendingJobFromDb(jobId)
}

export const getPendingJob = (jobId: string) => {
  return Dexie.deepClone(pendingJobs[jobId])
}

export const getAllPendingJobs = (status?: JobStatus): Array<any> => {
  const jobs = Object.values(pendingJobs)
  return (status ? jobs.filter((job) => job.jobStatus === status) : jobs).map(
    (job) => Dexie.deepClone(job)
  )
}

export const createPanelSnapshotReader = () => {
  const copies = new WeakMap<IPendingJob, IPendingJob>()
  let previousDone: IPendingJob[] = []
  return () => {
    const done: IPendingJob[] = Array.from(deferred.values())
    const other: IPendingJob[] = []
    for (const job of Object.values(pendingJobs)) {
      if (job.jobStatus !== JobStatus.Done) {
        other.push(Dexie.deepClone(job))
        continue
      }
      let copy = copies.get(job)
      if (!copy) {
        copy = Dexie.deepClone(job)
        copies.set(job, copy)
      }
      done.push(copy)
    }
    if (deferred.size || timestampOrder.size) done.sort((a, b) => a.id - b.id)
    if (
      done.length !== previousDone.length ||
      done.some((job, index) => job !== previousDone[index])
    )
      previousDone = done
    return { done: previousDone, other }
  }
}

export const getActivePendingJobs = () =>
  Object.values(pendingJobs)
    .filter(
      (job) =>
        job.jobStatus === JobStatus.Waiting ||
        job.jobStatus === JobStatus.Queued ||
        job.jobStatus === JobStatus.Processing
    )
    .map((job) => Dexie.deepClone(job))

export const setPendingJob = (pendingJob: IPendingJob) => {
  if (!pendingJob || !pendingJob.jobId) {
    return
  }

  deferred.delete(pendingJob.id)
  logDebug('setPendingJob', pendingJob)
  const { jobId } = pendingJob
  markChanged()
  pendingJobs[jobId] = Dexie.deepClone(pendingJob)
}

// Requests contain records, arrays and primitives. Treat other structured-clone
// types conservatively so that a changed opaque value always reaches the cache.
function sameRequestData(a: any, b: any): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false
  } else if (
    Object.prototype.toString.call(a) !== '[object Object]' ||
    Object.prototype.toString.call(b) !== '[object Object]'
  ) {
    return false
  }
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        sameRequestData(a[key], b[key])
    )
  )
}

export const refreshPolledBatch = (row: IPendingJob) => {
  if (row.jobId && !sameRequestData(pendingJobs[row.jobId], row))
    setPendingJob(row)
}

// Handles updating jobId in both database and in-memory cache.
export const updatePendingJobV2 = (pendingJob: IPendingJob) => {
  if (!pendingJob || !pendingJob.jobId) {
    return
  }

  const { jobId } = pendingJob
  logDebug('updatePendingJobV2', pendingJob)

  if (pendingJobs[jobId]) {
    markChanged()
    pendingJobs[jobId] = Dexie.deepClone(pendingJob)

    return updatePendingJobInDexie(pendingJob.id, Object.assign({}, pendingJob))
  }
}

export const updatePendingJobProperties = (
  jobId: string,
  updateObject = {}
) => {
  if (pendingJobs[jobId]) {
    const updated = { ...pendingJobs[jobId], ...updateObject }
    markChanged()
    pendingJobs[jobId] = Dexie.deepClone(updated)
  }
}

export const updatePendingJobId = (oldId: string = '', newId: string) => {
  if (oldId && newId && pendingJobs[oldId]) {
    markChanged()
    pendingJobs[newId] = Dexie.deepClone(pendingJobs[oldId])
    pendingJobs[newId].jobId = newId
    delete pendingJobs[oldId]
  }
}

export const failWaitingSiblingsInCache = (
  parentJobId: string,
  errorMessage: string
) => {
  for (const job of Object.values(pendingJobs)) {
    if (
      job.parentJobId === parentJobId &&
      job.jobStatus === JobStatus.Waiting
    ) {
      markChanged()
      job.jobStatus = JobStatus.Error
      job.errorMessage = errorMessage
    }
  }
}

const initWindow = () => {
  if (typeof window !== 'undefined') {
    if (!window._artbot) window._artbot = {}
    window._artbot.getAllPendingJobs = getAllPendingJobs
  }
}

initWindow()
