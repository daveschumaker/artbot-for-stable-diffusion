import type { MySubClassedDexie } from './dexie'
import {
  readThumbnails,
  saveThumbnails,
  thumbnailState,
  thumbnailVersion
} from './galleryThumbnails'

export type GallerySource = {
  id: number
  jobId: string
  thumbnail?: string
  base64String?: string
  width?: number
  height?: number
  prompt?: string
  favorited?: boolean
  sampler?: string
  models?: string[]
  model?: string
}

// An allowlist keeps originals, masks, canvas data and all other request
// fields out of React. Older images may have no thumbnail yet.
function tile(row: GallerySource) {
  return {
    id: row.id,
    jobId: row.jobId,
    preview: row.thumbnail || row.base64String || '',
    width: row.width,
    height: row.height,
    prompt: row.prompt ?? '',
    favorited: row.favorited === true,
    sampler: row.sampler ?? '',
    model: row.models?.[0] ?? row.model ?? 'stable_diffusion'
  }
}

export type GalleryPreview = ReturnType<typeof tile>

// Keep a few pages in this tab only. Cap both entry count and payload so
// unusual thumbnails or long prompts can't turn this into a second library.
const maxTiles = 300
const maxChars = 4 * 1024 * 1024

export class GalleryPreviews {
  private tiles = new Map<number, GalleryPreview>()
  // Filter scans may touch thousands of rows. Persist only tiles actually
  // displayed, using the version captured before the original was read.
  private pending = new WeakMap<GalleryPreview, string>()
  private chars = 0
  revision = 0

  get empty() {
    return this.tiles.size === 0
  }

  private size(item: GalleryPreview) {
    return (
      item.preview.length +
      item.prompt.length +
      item.model.length +
      item.sampler.length +
      item.jobId.length
    )
  }

  private remove(id: number) {
    const item = this.tiles.get(id)
    if (item) {
      this.chars -= this.size(item)
      this.tiles.delete(id)
    }
  }

  invalidate(id?: number) {
    this.revision++
    if (id !== undefined) return this.remove(id)
    this.tiles.clear()
    this.chars = 0
  }

  remember(
    row: GallerySource,
    revision = this.revision,
    state?: ReturnType<typeof thumbnailState>
  ) {
    const item = tile(row)
    // A write can commit while a page or metadata scan is reading old rows.
    if (revision !== this.revision || !row.thumbnail || !item.jobId) return item
    if (state) this.pending.set(item, thumbnailVersion(state, item.id))
    return this.keep(item)
  }

  private keep(item: GalleryPreview) {
    const size = this.size(item)
    if (!Number.isFinite(size) || size > maxChars) return item
    this.remove(item.id)
    while (this.tiles.size >= maxTiles || this.chars + size > maxChars) {
      this.remove(this.tiles.keys().next().value!)
    }
    this.tiles.set(item.id, item)
    this.chars += size
    return item
  }

  persist(library: MySubClassedDexie, images: GalleryPreview[]) {
    const pending = images.flatMap((tile) => {
      const version = this.pending.get(tile)
      this.pending.delete(tile)
      return version ? [{ tile, version }] : []
    })
    if (pending.length) void saveThumbnails(library, pending)
  }

  async read(library: MySubClassedDexie, ids: number[]) {
    const revision = this.revision
    const missing: number[] = []
    const page = new Map<number, GalleryPreview>()
    for (const id of ids) {
      const item = this.tiles.get(id)
      if (!item) {
        missing.push(id)
        continue
      }
      this.tiles.delete(id)
      this.tiles.set(id, item)
      page.set(id, item)
    }
    if (missing.length && thumbnailState(library)) {
      const saved = await readThumbnails(library, missing)
      if (revision === this.revision) {
        for (const item of saved) page.set(item.id, this.keep(item))
      }
    }
    const originals = missing.filter((id) => !page.has(id))
    if (originals.length) {
      const state = thumbnailState(library, true)
      const rows = await library.completed.bulkGet(originals)
      for (const row of rows) {
        if (row) page.set(row.id, this.remember(row, revision, state))
      }
    }
    const images = ids.flatMap((id) => page.get(id) ?? [])
    this.persist(library, images)
    return images
  }
}
