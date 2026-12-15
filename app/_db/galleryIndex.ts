import Dexie, { cmp, type ObservabilitySet, RangeSet } from 'dexie'
import { SourceProcessing } from 'app/_data-models/SourceProcessing'
import { db, type MySubClassedDexie } from './dexie'
import { prepareThumbnails, thumbnailState } from './galleryThumbnails'
import {
  GalleryPreviews,
  type GalleryPreview,
  type GallerySource
} from './galleryPreviews'
import {
  openGallerySnapshot,
  prepareGallerySnapshot,
  saveGallerySnapshot,
  snapshotIsClean
} from './gallerySnapshot'

// Never keep prompts, masks, thumbnails or originals in either index.
function metadata(row: {
  id: number
  timestamp: number
  models?: string[]
  model?: string
  favorited?: boolean
  upscaled?: boolean
  img2img?: boolean
  source_processing?: string
  source_mask?: string
}) {
  const processing = row.source_processing
  return {
    id: row.id,
    timestamp: row.timestamp,
    models: row.models,
    model: row.model,
    favorited: row.favorited === true,
    unfavorited: row.favorited !== true,
    upscaled: row.upscaled === true,
    text2img:
      !row.img2img && (!processing || processing === SourceProcessing.Prompt),
    img2img: Boolean(row.img2img || processing === SourceProcessing.Img2Img),
    inpainting:
      processing === SourceProcessing.InPainting || Boolean(row.source_mask)
  }
}

export type Metadata = ReturnType<typeof metadata>

function matches(entry: Metadata, filter: string, model: string) {
  switch (filter) {
    case 'model':
      return entry.models?.includes(model) || entry.model?.includes(model)
    case 'favorited':
    case 'unfavorited':
    case 'upscaled':
    case 'text2img':
    case 'img2img':
    case 'inpainting':
      return entry[filter]
    default:
      return true
  }
}

const opening = new WeakSet<MySubClassedDexie>()

// Dexie reports committed primary keys, including changes from other tabs.
export function onGalleryChange(
  library: MySubClassedDexie,
  changed: (keys: RangeSet) => void
) {
  const part = `idb://${library.name}/completed/`
  // Dexie announces every table as changed when it creates a database.
  // The first read already waits for that transaction, so observing it as
  // an edit would discard the startup page and schedule a second refresh.
  // A second subscriber may mount while the upgrade is still in flight.
  if (!library.isOpen() && !library.hasBeenClosed() && !opening.has(library)) {
    opening.add(library)
    const settled = () => {
      opening.delete(library)
    }
    Promise.resolve(library.open()).then(settled, settled)
  }
  const listener = (parts: ObservabilitySet) => {
    if (!opening.has(library) && parts[part]) changed(RangeSet(parts[part]))
  }
  Dexie.on('storagemutated', listener)
  return () => Dexie.on.storagemutated.unsubscribe(listener)
}

// Read in short transactions so a large library doesn't block queue writes.
const chunkSize = 32

class GalleryIndex {
  readonly previews = new GalleryPreviews()
  private entries = new Map<number, Metadata>()
  private ordered: Metadata[] = []
  private dirty = new Set<number>()
  private rebuild = true
  private pending?: Promise<void>
  private prepared?: ReturnType<typeof this.prepareEntries>

  constructor(readonly library: MySubClassedDexie) {
    const unsubscribe = onGalleryChange(library, (keys) => {
      this.prepared = undefined
      for (const { from, to } of keys) {
        if (from !== to || typeof from !== 'number') {
          // A clear or bulk import can invalidate the whole key range.
          this.previews.invalidate()
          this.rebuild = true
          return
        }
        this.previews.invalidate(from)
        if (!this.rebuild) this.dirty.add(from)
      }
    })
    const close = () => {
      this.previews.invalidate()
      unsubscribe()
      library.on.close.unsubscribe(close)
      if (current === this) current = undefined
    }
    library.on('close', close)
  }

  private async prepareEntries(totalImages: number) {
    const saved = await prepareGallerySnapshot(this.library, totalImages)
    if (!saved) return
    const entries = new Map<number, Metadata>()
    for (const entry of saved.entries) entries.set(entry.id, entry)
    if (entries.size !== totalImages) return
    return { token: saved.token, entries, ordered: this.orderEntries(entries) }
  }

  async prepare(totalImages: number) {
    if (this.rebuild && !this.pending) {
      this.prepared ??= this.prepareEntries(totalImages).catch(() => undefined)
      await this.prepared
    }
  }

  private async readChanges(changed: number[]) {
    for (let i = 0; i < changed.length; i += chunkSize) {
      const ids = changed.slice(i, i + chunkSize)
      const revision = this.previews.revision
      const state = thumbnailState(this.library, true)
      const rows = await this.library.completed.bulkGet(ids)
      for (const id of ids) this.entries.delete(id)
      for (const row of rows) {
        if (!row) continue
        this.entries.set(row.id, metadata(row))
        this.previews.remember(row, revision, state)
      }
    }
  }

  private async load() {
    const snapshot = await openGallerySnapshot(this.library)
    this.entries.clear()
    if (snapshot?.entries) {
      for (const entry of snapshot.entries) this.entries.set(entry.id, entry)
      await this.readChanges(snapshot.dirty)
    }
    if (!snapshot?.entries || this.entries.size !== snapshot.count) {
      this.entries.clear()
      const table = this.library.completed
      let last: number | undefined
      while (!this.rebuild) {
        const chunk =
          last === undefined ? table : table.where(':id').above(last)
        const revision = this.previews.revision
        const state = thumbnailState(this.library, true)
        const rows = await chunk.limit(chunkSize).toArray()
        for (const row of rows) {
          this.entries.set(row.id, metadata(row))
          this.previews.remember(row, revision, state)
        }
        if (rows.length < chunkSize) break
        last = rows[rows.length - 1].id
      }
    }
    if (snapshot?.token && !this.rebuild) {
      await saveGallerySnapshot(
        snapshot.token,
        Array.from(this.entries.values())
      )
    }
  }

  private async update() {
    const changed = Array.from(this.dirty)
    this.dirty.clear()
    if (this.rebuild) {
      this.rebuild = false
      const prepared = await this.prepared
      this.prepared = undefined
      if (prepared && snapshotIsClean(this.library, prepared.token)) {
        this.entries = prepared.entries
        this.ordered = prepared.ordered
        return
      }
      await this.load()
    } else {
      await this.readChanges(changed)
    }

    this.ordered = this.orderEntries(this.entries)
  }

  private orderEntries(entries: Map<number, Metadata>) {
    // Match IndexedDB's timestamp index without another full key read on
    // every favorite change. Records without an indexable key are omitted.
    return Array.from(entries.values())
      .filter(({ timestamp }) => {
        if (typeof timestamp === 'number') return !Number.isNaN(timestamp)
        try {
          return indexedDB.cmp(timestamp, timestamp) === 0
        } catch {
          return false
        }
      })
      .sort((a, b) => cmp(a.timestamp, b.timestamp) || cmp(a.id, b.id))
  }

  async matchingKeys(filter: string, model: string) {
    // Share a cold build across rapid switches. Drain writes committed mid-scan.
    while (this.pending || this.rebuild || this.dirty.size) {
      this.pending ??= this.update()
        .catch((error) => {
          this.rebuild = true
          throw error
        })
        .finally(() => {
          this.pending = undefined
        })
      await this.pending
    }
    return this.ordered
      .filter((entry) => matches(entry, filter, model))
      .map((entry) => entry.id)
  }
}

let current: GalleryIndex | undefined

function galleryIndex() {
  if (current?.library !== db) current = new GalleryIndex(db)
  return current
}

export function prepareGalleryFilters(totalImages: number) {
  return galleryIndex().prepare(totalImages)
}

export function galleryPreviews() {
  return galleryIndex().previews
}

type GalleryQuery = {
  filterType: string
  model: string
  sort: string
  offset: number
  limit: number
}

async function matchingPage(
  index: GalleryIndex,
  { filterType, model, sort, offset, limit }: GalleryQuery
) {
  const keys = await index.matchingKeys(filterType, model)
  if (sort !== 'old') keys.reverse()
  return { ids: keys.slice(offset, offset + limit), totalImages: keys.length }
}

export async function filteredGalleryPage(query: GalleryQuery) {
  const index = galleryIndex()
  const { ids, totalImages } = await matchingPage(index, query)
  const images = ids.length ? await index.library.completed.bulkGet(ids) : []
  return { images: images.filter(Boolean), totalImages }
}

export async function galleryPreviewPage(
  query: GalleryQuery
): Promise<{ images: GalleryPreview[]; totalImages: number }> {
  const index = galleryIndex()
  const { library, previews } = index
  const cached = previews.empty && thumbnailState(library)
  if (cached) prepareThumbnails()
  if (query.filterType === 'all') {
    const ordered = library.completed.orderBy('timestamp')
    if (query.sort !== 'old') ordered.reverse()
    // Keep the single bounded read for the first visit to an uncached
    // library. On reload only timestamp keys and missing rows are needed.
    if (!query.offset && previews.empty && !cached) {
      const revision = previews.revision
      const state = thumbnailState(library, true)
      const [rows, totalImages] = await Promise.all([
        ordered.limit(query.limit).toArray(),
        library.completed.count()
      ])
      const images = rows.map((row: GallerySource) =>
        previews.remember(row, revision, state)
      )
      previews.persist(library, images)
      return { images, totalImages }
    }
    const [images, totalImages] = await Promise.all([
      ordered
        .offset(query.offset)
        .limit(query.limit)
        .primaryKeys()
        .then((ids: number[]) => previews.read(library, ids)),
      library.completed.count()
    ])
    return { images, totalImages }
  }
  const { ids, totalImages } = await matchingPage(index, query)
  return { images: await previews.read(library, ids), totalImages }
}
