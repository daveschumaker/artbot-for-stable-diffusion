/**
 * @jest-environment ./test-utils/jsdomWithIndexedDb.js
 */
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { JobStatus } from '_types'
import { addCompletedJobToDexie } from 'app/_utils/db'
import { saveBatchImageAndCard } from './batchTransactions'
import { db } from './dexie'
import { galleryPreviewPage } from './galleryIndex'
import { GalleryPreviews } from './galleryPreviews'
import {
  readThumbnails,
  saveThumbnails,
  thumbnailState,
  thumbnailVersion
} from './galleryThumbnails'

const query = { filterType: 'all', model: '', sort: 'new', limit: 2, offset: 0 }
const image = {
  jobId: 'first',
  timestamp: 1,
  thumbnail: 'small',
  prompt: 'flower',
  base64String: 'private-original',
  source_image: 'private-source',
  source_mask: 'private-mask',
  canvasData: 'private-canvas'
}
const cache = new Dexie('ArtBotGalleryThumbnails')
cache.version(1).stores({ tiles: 'id, saved' })
const tiles = cache.table('tiles')

// Persistence is deliberately off the rendering path.
async function stored(count: number) {
  for (let i = 0; i < 100; i++) {
    if ((await tiles.count()) === count) return tiles.toArray()
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('Thumbnail write did not settle')
}

beforeEach(async () => {
  await db.open()
  await cache.open()
})

afterEach(async () => {
  localStorage.clear()
  db.close()
  cache.close()
  await Dexie.delete('imageHorde')
  await Dexie.delete('ArtBotGalleryThumbnails')
})

it('seeds committed single and batch images before the first gallery visit', async () => {
  await addCompletedJobToDexie(image)
  const request = { jobId: 'batch', jobStatus: JobStatus.Processing }
  const id = await db.pending.add(request)
  const owner = { id, jobId: request.jobId }
  await saveBatchImageAndCard(owner, { ...image, jobId: 'second' })
  const rows = await stored(2)
  expect(rows.map((row) => row.tile.jobId)).toEqual(['first', 'second'])
  expect(JSON.stringify(rows)).not.toContain('private-')
  await expect(
    db.transaction('rw', db.completed, db.pending, db.settings, async () => {
      await saveBatchImageAndCard(owner, { ...image, jobId: 'failed' })
      throw new Error('rollback')
    })
  ).rejects.toThrow('rollback')
  expect(
    await db.settings.where({ name: 'pendingImageCount' }).toArray()
  ).toMatchObject([{ generationId: 'second' }])
  expect(await db.completed.count()).toBe(2)
  expect(await tiles.count()).toBe(2)
  const idAfterRollback = await db.completed.add({
    ...image,
    jobId: 'replacement',
    timestamp: 3
  })
  expect(idAfterRollback).toBe(3)
  expect((await galleryPreviewPage(query)).images[0].jobId).toBe('replacement')
  await stored(3)
  expect((await tiles.get(3)).tile.jobId).toBe('replacement')
})

it('keeps the library writable if a cache edit exceeds storage quota', async () => {
  await db.completed.add({ ...image })
  await galleryPreviewPage(query)
  await stored(1)
  const write = jest
    .spyOn(Storage.prototype, 'setItem')
    .mockImplementation(() => {
      throw new Error('quota exceeded')
    })
  try {
    await db.completed.update(1, { thumbnail: 'changed' })
    expect((await new GalleryPreviews().read(db, [1]))[0].preview).toBe(
      'changed'
    )
    await stored(0)
  } finally {
    write.mockRestore()
  }
})

it('backfills just the requested page and never copies fallback originals', async () => {
  await db.completed.bulkAdd([
    image,
    { ...image, jobId: 'old', timestamp: 0 },
    { ...image, jobId: 'legacy', timestamp: 2, thumbnail: '' }
  ])
  const page = await galleryPreviewPage(query)
  expect(page.images.map((item) => item.preview)).toEqual([
    'private-original',
    'small'
  ])
  const rows = await stored(1)
  expect(rows[0].id).toBe(1)
  expect(JSON.stringify(rows)).not.toContain('private-')
  const read = jest.spyOn(db.completed, 'bulkGet')
  const fresh = await new GalleryPreviews().read(db, [3, 1])
  expect(fresh).toEqual(page.images)
  expect(read).toHaveBeenCalledWith([3])
  read.mockRestore()
})

it('keeps timestamp order across a missing middle tile and repairs only that tile', async () => {
  await db.completed.bulkAdd([
    { ...image, jobId: 'newest', timestamp: 3 },
    { ...image, jobId: 'oldest', timestamp: 1 },
    { ...image, jobId: 'middle', timestamp: 2 }
  ])
  const page = await galleryPreviewPage({ ...query, limit: 3 })
  await stored(3)
  await tiles.delete(2)
  const ids = [1, 3, 2]
  expect((await readThumbnails(db, ids)).map((row) => row.id)).toEqual([1, 3])
  const read = jest.spyOn(db.completed, 'bulkGet')
  try {
    expect(await new GalleryPreviews().read(db, ids)).toEqual(page.images)
    expect(read).toHaveBeenCalledTimes(1)
    expect(read).toHaveBeenCalledWith([2])
    await stored(3)
  } finally {
    read.mockRestore()
  }
})

it('rejects late writes, aborted changes, deletions and reused IDs', async () => {
  const id = await db.completed.add({ ...image })
  const [tile] = (await galleryPreviewPage(query)).images
  const version = thumbnailVersion(thumbnailState(db)!, id)
  await stored(1)
  await db.completed.update(id, { thumbnail: 'changed' })
  await saveThumbnails(db, [{ tile, version }])
  expect(await readThumbnails(db, [id])).toEqual([])
  await expect(
    db.transaction('rw', db.completed, async () => {
      await db.completed.update(id, { thumbnail: 'aborted' })
      throw new Error('rollback')
    })
  ).rejects.toThrow('rollback')
  expect((await new GalleryPreviews().read(db, [id]))[0].preview).toBe(
    'changed'
  )
  await db.completed.delete(id)
  await stored(0)
  await db.completed.add({ ...image, id, jobId: 'replacement' })
  expect((await new GalleryPreviews().read(db, [id]))[0].jobId).toBe(
    'replacement'
  )
  await stored(1)
})

it('falls back on corrupt entries, a switched generation or a lost cache', async () => {
  await db.completed.bulkAdd([
    image,
    { ...image, jobId: 'other', timestamp: 2 }
  ])
  await galleryPreviewPage(query)
  await stored(2)
  await tiles.update(1, { 'tile.preview': null })
  expect((await readThumbnails(db, [1, 2])).map((t) => t.id)).toEqual([2])
  localStorage.setItem(
    'ArtBotLibrarySelection',
    JSON.stringify({ name: db.name, generation: 'new' })
  )
  expect(await readThumbnails(db, [2])).toEqual([])
  await tiles.clear()
  expect((await new GalleryPreviews().read(db, [1]))[0].preview).toBe('small')
  await stored(1)
})

it('keeps at most 512 projections and drops oversized tiles', async () => {
  const state = thumbnailState(db, true)!
  const previews = new GalleryPreviews()
  const rows = Array.from({ length: 514 }, (_, id) => ({
    version: thumbnailVersion(state, id),
    tile: previews.remember({
      ...image,
      id,
      thumbnail: id === 513 ? 'x'.repeat(65537) : 'small'
    })
  }))
  await saveThumbnails(db, rows)
  expect(await tiles.count()).toBe(512)
  expect(await tiles.get(0)).toBeUndefined()
  expect(await tiles.get(513)).toBeUndefined()
})
