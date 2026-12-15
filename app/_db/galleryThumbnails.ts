import Dexie from 'dexie'
import { selection } from 'app/_backup/platform'
import type { MySubClassedDexie } from './dexie'
import type { GalleryPreview } from './galleryPreviews'

// A disposable store, never part of a library export or schema upgrade.
// Bound both the number of records and the payload of each one.
const maxRows = 512
const maxChars = 64 * 1024
const key = 'ArtBotGalleryThumbnails:v1'
type State = {
  library: string
  generation: string
  epoch: string
  edits: Record<number, string>
}
type Stored = {
  id: number
  version: string
  saved: number
  tile: GalleryPreview
}

const token = () => crypto.getRandomValues(new Uint32Array(4)).join('-')
export const thumbnailVersion = (state: State, id: number) =>
  state.edits[id] ?? state.epoch

export function thumbnailState(library: MySubClassedDexie, create = false) {
  try {
    const selected = selection()
    if (library.name !== (selected?.name ?? 'imageHorde')) return
    const generation = selected?.generation ?? ''
    const raw = localStorage.getItem(key)
    const state: State | null = raw ? JSON.parse(raw) : null
    if (
      state?.library === library.name &&
      state.generation === generation &&
      typeof state.epoch === 'string' &&
      state.edits &&
      typeof state.edits === 'object'
    )
      return state
    if (!create) return
    // Retire any projections left by a previous library or restore.
    if (state) clearThumbnails()
    const next: State = {
      library: library.name,
      generation,
      epoch: token(),
      edits: {}
    }
    localStorage.setItem(key, JSON.stringify(next))
    return next
  } catch {
    // Disabled or full storage must never prevent a library read.
  }
}

let connection: Dexie | undefined

function thumbnailDatabase() {
  if (connection) return connection
  const cache = new Dexie('ArtBotGalleryThumbnails')
  cache.version(1).stores({ tiles: 'id, saved' })
  cache.on('close', () => {
    if (connection === cache) connection = undefined
  })
  connection = cache
  return cache
}

// Overlap opening the thumbnail database with retrieving the page's IDs.
export function prepareThumbnails() {
  if (!connection)
    void thumbnailDatabase()
      .open()
      .catch(() => undefined)
}

async function withTiles<T>(
  run: (table: Dexie.Table<Stored, number>) => Promise<T>
) {
  try {
    return await run(thumbnailDatabase().table('tiles'))
  } catch {
    // Missing, corrupt or quota-limited caches are ordinary misses.
  }
}

function clearThumbnails() {
  Dexie.ignoreTransaction(() => {
    const clearing = withTiles((table) => table.clear())
    const retired = connection
    connection = undefined
    void clearing.finally(() => retired?.close())
  })
}

// Mark an edit *before* the source transaction commits. A crash, abort or
// delayed cache write can then only cost a miss, never resurrect old pixels.
export function trackThumbnailWrites(library: MySubClassedDexie) {
  const deleted = new Set<number>()
  function invalidate(id?: number) {
    const state = thumbnailState(library)
    if (!state) return false
    try {
      if (
        id !== undefined &&
        Number.isSafeInteger(id) &&
        Object.keys(state.edits).length < 128
      ) {
        state.edits[id] = token()
        localStorage.setItem(key, JSON.stringify(state))
        return true
      }
    } catch {
      // If the edit log cannot grow, retire the entire generation.
    }
    try {
      localStorage.removeItem(key)
    } catch {
      // A browser storage policy must not abort the source transaction.
    }
    clearThumbnails()
    return false
  }
  const table = library.table<unknown, number>('completed')
  table.hook('updating', (_, id) => {
    invalidate(id)
  })
  table.hook('deleting', (id) => {
    if (!invalidate(id)) return
    deleted.add(id)
    if (deleted.size === 1) {
      Dexie.ignoreTransaction(() =>
        queueMicrotask(() => {
          const ids = Array.from(deleted)
          deleted.clear()
          void withTiles((tiles) => tiles.bulkDelete(ids))
        })
      )
    }
  })
  library.on('close', () => {
    invalidate()
    connection?.close()
  })
}

function valid(tile: GalleryPreview, id: number) {
  if (
    tile?.id !== id ||
    !tile.jobId ||
    !tile.preview ||
    typeof tile.favorited !== 'boolean' ||
    (tile.width != null && typeof tile.width !== 'number') ||
    (tile.height != null && typeof tile.height !== 'number')
  )
    return false
  const fields = [
    tile.preview,
    tile.prompt,
    tile.model,
    tile.jobId,
    tile.sampler
  ]
  return (
    fields.every((field) => typeof field === 'string') &&
    fields.reduce((sum, field) => sum + field.length, 0) <= maxChars
  )
}

export async function readThumbnails(
  library: MySubClassedDexie,
  ids: number[]
) {
  const rows = await withTiles(async (table) => {
    // Consecutive gallery IDs fit in one IndexedDB getAll. Timestamp order
    // can differ from ID order, and an evicted tile must leave a gap.
    if (ids.length > 1 && ids.every(Number.isSafeInteger)) {
      const first = Math.min(...ids)
      const last = Math.max(...ids)
      if (last - first + 1 === ids.length && new Set(ids).size === ids.length) {
        const range = await table
          .where(':id')
          .between(first, last, true, true)
          .toArray()
        const byId = new Map(range.map((row) => [row.id, row]))
        return ids.map((id) => byId.get(id))
      }
    }
    // Sparse filters should never pull unrelated thumbnails into memory.
    return table.bulkGet(ids)
  })
  const state = thumbnailState(library)
  if (!state || !rows) return []
  return rows.flatMap((row, i) =>
    row &&
    row.version === thumbnailVersion(state, ids[i]) &&
    valid(row.tile, ids[i])
      ? [row.tile]
      : []
  )
}

export async function saveThumbnails(
  library: MySubClassedDexie,
  tiles: { tile: GalleryPreview; version: string }[]
) {
  await withTiles((table) =>
    table.db.transaction('rw!', table, async () => {
      const current = thumbnailState(library)
      if (!current) return
      const saved = Date.now()
      const rows = tiles.flatMap(({ tile, version }) => {
        const id = tile.id
        if (thumbnailVersion(current, id) !== version || !valid(tile, id))
          return []
        return [{ id, version, saved, tile }]
      })
      if (!rows.length) return
      await table.bulkPut(rows)
      const excess = (await table.count()) - maxRows
      if (excess > 0) await table.orderBy('saved').limit(excess).delete()
    })
  )
}
