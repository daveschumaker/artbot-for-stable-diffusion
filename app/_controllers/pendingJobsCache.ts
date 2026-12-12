import { restoredJobsPaused } from 'app/_backup/platform'
import { db } from 'app/_db/dexie'
import type { Transaction } from 'dexie'
/**
 * pendingJobsCache
 *
 * The purpose of this cache is to do an initial fetch of pending jobs data
 * from IndexedDb and then store all subsequent changes in browser memory
 * for quicker look ups and access.
 *
 * Otherwise, having components such as the PendingItems page and panels
 * fetch pending data from IndexedDb becomes very slow and eventually
 * causes the page to crash due to OOM errors.
 */

import cloneDeep from 'clone-deep'
import { JobStatus } from '_types'
import {
  allPendingJobs,
  deletePendingJobFromDb,
  failStaleRequestedJobs,
  getPendingJobById,
  updatePendingJobInDexie
} from 'app/_utils/db'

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

// A suspended tab can miss notifications. On takeover, read active rows and
// compare primary keys so thousands of existing Done cards stay in memory.
export async function reconcilePendingJobs(changed?: number[]) {
  const library = db
  const before = new Map(Object.values(pendingJobs).map((row) => [row.id, row]))
  const ids =
    changed ??
    (await library.transaction('r', library.pending, async () => {
      const keys: number[] = await library.pending.toCollection().primaryKeys()
      const current = new Set(keys)
      return [
        ...keys.filter((id) => before.get(id)?.jobStatus !== JobStatus.Done),
        ...[...before.keys()].filter((id) => !current.has(id))
      ]
    }))
  if (!ids.length) return
  const rows: (IPendingJob | undefined)[] = await library.pending.bulkGet(ids)
  if (db !== library) return
  const now = new Map(Object.values(pendingJobs).map((row) => [row.id, row]))
  ids.forEach((id, index) => {
    const old = before.get(id)
    if (old !== now.get(id)) return
    const row = rows[index]
    if (old?.jobId && old.jobId !== row?.jobId) {
      delete pendingJobs[old.jobId]
      revision++
    }
    if (row?.jobId) refreshPolledBatch(row)
  })
}

// Send only changed primary keys, once the entire transaction has committed.
export function watchPendingCommits() {
  if (typeof BroadcastChannel === 'undefined') return
  const library = db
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

export const initLoadPendingJobsFromDb = async () => {
  if (typeof window !== 'undefined') {
    window.DEBUG_PENDING_CACHE = DEBUG_PENDING_CACHE
  }

  // Before loading, so the cache never shows these as still in progress.
  try {
    if (!restoredJobsPaused()) await failStaleRequestedJobs()
  } catch (err) {
    logDebug('failStaleRequestedJobs failed', err)
  }

  const jobs = await allPendingJobs()
  logDebug('initLoadPendingJobsFromDb', jobs)

  revision++
  jobs.forEach((job: any) => {
    pendingJobs[job.jobId] = job
  })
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

  revision++
  if (cachedJobId && (!row || row.jobId !== cachedJobId)) {
    delete pendingJobs[cachedJobId]
  }
  if (row?.jobId) {
    pendingJobs[row.jobId] = cloneDeep(row)
  }
}

export const deletePendingJobs = async (status?: any) => {
  revision++
  if (status) {
    const jobs = { ...pendingJobs }
    for (const key in jobs) {
      if (jobs[key]?.jobStatus === status) {
        delete pendingJobs[key]
      }
    }
  } else {
    pendingJobs = {}
  }
}

export const deletePendingJob = async (jobId: string) => {
  revision++
  delete pendingJobs[jobId]
  await deletePendingJobFromDb(jobId)
}

export const getPendingJob = (jobId: string) => {
  return cloneDeep(pendingJobs[jobId])
}

export const getAllPendingJobs = (status?: JobStatus): Array<any> => {
  const jobs = Object.values(pendingJobs)
  return (status ? jobs.filter((job) => job.jobStatus === status) : jobs).map(
    (job) => cloneDeep(job)
  )
}

export const createPanelSnapshotReader = () => {
  const copies = new WeakMap<IPendingJob, IPendingJob>()
  let previousDone: IPendingJob[] = []
  return () => {
    const done: IPendingJob[] = []
    const other: IPendingJob[] = []
    for (const job of Object.values(pendingJobs)) {
      if (job.jobStatus !== JobStatus.Done) {
        other.push(cloneDeep(job))
        continue
      }
      let copy = copies.get(job)
      if (!copy) {
        copy = cloneDeep(job)
        copies.set(job, copy)
      }
      done.push(copy)
    }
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
    .map((job) => cloneDeep(job))

export const setPendingJob = (pendingJob: IPendingJob) => {
  if (!pendingJob || !pendingJob.jobId) {
    return
  }

  logDebug('setPendingJob', pendingJob)
  const { jobId } = pendingJob
  revision++
  pendingJobs[jobId] = cloneDeep(pendingJob)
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
    revision++
    pendingJobs[jobId] = cloneDeep(pendingJob)

    return updatePendingJobInDexie(pendingJob.id, Object.assign({}, pendingJob))
  }
}

export const updatePendingJobProperties = (
  jobId: string,
  updateObject = {}
) => {
  if (pendingJobs[jobId]) {
    const updated = { ...pendingJobs[jobId], ...updateObject }
    revision++
    pendingJobs[jobId] = cloneDeep(updated)
  }
}

export const updatePendingJobId = (oldId: string = '', newId: string) => {
  if (oldId && newId && pendingJobs[oldId]) {
    revision++
    pendingJobs[newId] = cloneDeep(pendingJobs[oldId])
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
      revision++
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
