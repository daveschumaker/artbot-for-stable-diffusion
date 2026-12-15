import Dexie from 'dexie'
import { JobStatus } from '_types'
import { restoredJobsPaused } from 'app/_backup/platform'
import { readPendingQueue } from 'app/_db/pendingQueueIndex'
import { recoverBatchSubmissions } from 'app/_db/batchTransactions'
import {
  allPendingJobs,
  deletePendingJobFromDb,
  getPendingJobById,
  updatePendingJobInDexie,
  type PendingJob
} from 'app/_db/pendingJobs'
import { createDeferredCards } from './deferredCards'

export { INITIAL_SIDEBAR_CARDS } from './deferredCards'

declare global {
  interface Window {
    DEBUG_PENDING_JOBS?: boolean
    DEBUG_PENDING_CACHE?: () => Promise<void>
  }
}

let pendingJobs: Record<string, PendingJob> = {}
let revision = 0
export const pendingJobsRevision = () => revision

const subscribers = new Set<() => void>()
let frame: number | undefined

// Background tabs can process jobs even when animation frames are suspended.
const queueListeners = new Set<() => void>()
let notifying = false

export function subscribeQueueChanges(listener: () => void) {
  queueListeners.add(listener)
  return () => queueListeners.delete(listener)
}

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
  if (queueListeners.size && !notifying) {
    notifying = true
    queueMicrotask(() => {
      notifying = false
      queueListeners.forEach((listener) => listener())
    })
  }
  if (!subscribers.size || frame !== undefined) return
  frame = requestAnimationFrame(() => {
    frame = undefined
    subscribers.forEach((refresh) => refresh())
  })
}

const deferred = new Map<number, PendingJob>()
const cards = createDeferredCards(deferred, (id, row) => {
  if (row?.jobId) setPendingJob(row)
  else forgetDeferredCard(id)
})
export const { loadDoneCard, registerQueueSidebar, compareDoneCards } = cards

function loadedRows() {
  return new Map(Object.values(pendingJobs).map((row) => [row.id, row]))
}

// A targeted update needn't copy the full history of deferred cards.
function cachedRows(changed?: number[]) {
  const rows = loadedRows()
  if (changed) {
    for (const id of changed) {
      const slot = deferred.get(id)
      if (slot) rows.set(id, slot)
    }
  } else {
    for (const [id, slot] of deferred) rows.set(id, slot)
  }
  return rows
}

export async function reconcilePendingJobs(changed?: number[]) {
  const cache = pendingJobs
  const before = cachedRows(changed)
  const snapshot = await readPendingQueue(before, cards.sidebarCount, changed)
  if (!snapshot || cache !== pendingJobs) return

  // Keep any newer edit, deletion or card load that landed during the read.
  const { index, ids, rows } = snapshot
  const now = loadedRows()
  function apply(id: number, row?: PendingJob) {
    const old = before.get(id)
    if (old !== (now.get(id) ?? deferred.get(id))) return
    if (old?.jobId && old.jobId !== row?.jobId) {
      delete pendingJobs[old.jobId]
      markChanged()
    }
    if (row?.deferred) {
      deferred.set(id, row)
      markChanged()
    } else if (row?.jobId) {
      refreshPolledBatch(row)
    } else {
      forgetDeferredCard(id)
    }
  }

  if (index) {
    for (const id of before.keys()) if (!index.keys.has(id)) apply(id)
    for (const id of index.deferred) {
      if (before.get(id)?.jobStatus !== JobStatus.Done)
        apply(id, { id, jobStatus: JobStatus.Done, deferred: true })
    }
  }
  ids.forEach((id, i) => apply(id, rows[i]))
  if (index) cards.setOrder(index.order)
}

export function forgetDeferredCard(id: number) {
  if (!deferred.delete(id)) return
  cards.forget(id)
  markChanged()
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
  let row: PendingJob | undefined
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
    cards.forget(id)
  }
  for (const [key, job] of Object.entries(pendingJobs)) {
    if (removed.has(job.id)) delete pendingJobs[key]
  }
  markChanged()
}

export function resetPendingCache() {
  deferred.clear()
  cards.setOrder(new Map())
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
  const copies = new WeakMap<PendingJob, PendingJob>()
  let previousDone: PendingJob[] = []
  return () => {
    const done: PendingJob[] = Array.from(deferred.values())
    const other: PendingJob[] = []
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
    if (deferred.size || cards.hasOrder) done.sort((a, b) => a.id - b.id)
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

export const setPendingJob = (pendingJob: PendingJob) => {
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

export const refreshPolledBatch = (row: PendingJob) => {
  if (row.jobId && !sameRequestData(pendingJobs[row.jobId], row))
    setPendingJob(row)
}

// Handles updating jobId in both database and in-memory cache.
export const updatePendingJobV2 = (pendingJob: PendingJob) => {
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
