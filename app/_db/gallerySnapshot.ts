import Dexie from 'dexie'
import { selection } from 'app/_backup/platform'
import type { MySubClassedDexie } from './dexie'
import type { Metadata } from './galleryIndex'

// Disposable, outside the user database so older clients and backups still
// see exactly the original schema. Only the most recent library is cached.
const journalKey = 'ArtBotGalleryIndex:v1'
const maxChanges = 128
type Journal = {
  library: string
  generation: string
  token: string
  dirty: number[]
}
type Snapshot = { token: string; entries: Metadata[] }

function journal(): Journal | undefined {
  const raw = localStorage.getItem(journalKey)
  if (!raw) return
  const value = JSON.parse(raw)
  if (
    typeof value?.token === 'string' &&
    Array.isArray(value.dirty) &&
    value.dirty.length <= maxChanges &&
    value.dirty.every(Number.isSafeInteger)
  )
    return value
}

function discard() {
  try {
    localStorage.removeItem(journalKey)
  } catch {
    // Storage may be disabled. Image writes must still work.
  }
}

// Record affected IDs inside the source transaction, before it commits.
// An abort only causes a redundant read. A tab closing just after commit
// cannot leave a snapshot marked clean. Large imports fall back to a scan.
export function trackGalleryWrites(library: MySubClassedDexie) {
  function changed(id?: number) {
    try {
      const state = journal()
      if (!state || state.library !== library.name) return
      if (id === undefined || !Number.isSafeInteger(id)) return discard()
      if (state.dirty.includes(id)) return
      if (state.dirty.length >= maxChanges) return discard()
      state.dirty.push(id)
      localStorage.setItem(journalKey, JSON.stringify(state))
    } catch {
      discard()
    }
  }

  const table = library.table<unknown, number>('completed')
  table.hook('creating', function () {
    this.onsuccess = changed
  })
  table.hook('updating', (_, id) => changed(id))
  table.hook('deleting', (id) => changed(id))
  // Explicit closes precede native restores, which bypass Dexie's hooks.
  library.on('close', () => changed())
}

async function withCache<T>(run: (cache: Dexie) => Promise<T>) {
  const cache = new Dexie('ArtBotGalleryCache')
  cache.version(1).stores({ snapshots: '' })
  try {
    return await run(cache)
  } finally {
    cache.close()
  }
}

function currentJournal(library: MySubClassedDexie) {
  const state = journal()
  if (
    state?.library === library.name &&
    state.generation === (selection()?.generation ?? '')
  )
    return state
}

async function readSnapshot(token: string) {
  const saved = await withCache((cache) =>
    cache.table<Snapshot>('snapshots').get(0)
  )
  if (
    saved?.token === token &&
    Array.isArray(saved.entries) &&
    saved.entries.every(validEntry)
  )
    return saved
}

// Opening a menu is speculative. Never start a scan, rotate the journal
// or read a full image until the user actually chooses a filter.
export async function prepareGallerySnapshot(
  library: MySubClassedDexie,
  totalImages: number
) {
  try {
    const state = currentJournal(library)
    if (!state || state.dirty.length) return
    const saved = await readSnapshot(state.token)
    if (saved?.entries.length === totalImages) return saved
  } catch {
    // The actual query can retry using the usual recovery path.
  }
}

export function snapshotIsClean(library: MySubClassedDexie, token: string) {
  try {
    const state = currentJournal(library)
    return state?.token === token && !state.dirty.length
  } catch {
    return false
  }
}

type SnapshotRead = {
  entries?: Metadata[]
  dirty: number[]
  count: number
  token?: string
}

export async function openGallerySnapshot(
  library: MySubClassedDexie
): Promise<SnapshotRead | undefined> {
  try {
    const initial = currentJournal(library)
    // A direct filtered URL has no Show All count. Run the two independent
    // database reads together, then check for intervening edits.
    const [saved, total] = await Promise.all([
      initial && readSnapshot(initial.token),
      initial && !initial.dirty.length
        ? library.completed.toCollection().count()
        : undefined
    ])
    if (
      saved &&
      total === saved.entries.length &&
      snapshotIsClean(library, saved.token)
    ) {
      return { entries: saved.entries, dirty: [], count: total }
    }

    // Take the journal while the read transaction excludes new writes.
    return await library.transaction('r', library.completed, async () => {
      const count = await library.completed.toCollection().count()
      const state = currentJournal(library)
      const reuse = saved && state && state.token === saved.token
      const entries = reuse ? saved.entries : undefined
      const dirty = reuse ? state.dirty : []

      // Rotate before reading any images. Concurrent edits now belong to
      // the new snapshot, even if they arrive halfway through a long scan.
      // getRandomValues also works on a local HTTP development server.
      const token = crypto.getRandomValues(new Uint32Array(4)).join('-')
      localStorage.setItem(
        journalKey,
        JSON.stringify({
          library: library.name,
          generation: selection()?.generation ?? '',
          token,
          dirty: []
        })
      )
      return { entries, dirty, count, token }
    })
  } catch {
    discard()
    return undefined
  }
}

function validEntry(entry: Metadata) {
  return (
    Number.isSafeInteger(entry?.id) &&
    typeof entry.favorited === 'boolean' &&
    typeof entry.upscaled === 'boolean' &&
    typeof entry.text2img === 'boolean' &&
    typeof entry.img2img === 'boolean' &&
    typeof entry.inpainting === 'boolean' &&
    Array.isArray(entry.models) &&
    (entry.model == null || typeof entry.model === 'string')
  )
}

export async function saveGallerySnapshot(token: string, entries: Metadata[]) {
  try {
    if (journal()?.token !== token) return
    await withCache((cache) =>
      cache.table<Snapshot>('snapshots').put({ token, entries }, 0)
    )
  } catch {
    // Cache failures (including quota) must not hide a usable gallery.
    discard()
  }
}
