/**
 * @jest-environment ./test-utils/jsdomWithIndexedDb.js
 */
import 'fake-indexeddb/auto'
import Dexie from 'dexie'

const connections: Dexie[] = []
const query = {
  filterType: 'favorited',
  model: '',
  limit: 2,
  offset: 0,
  sort: 'new'
}

// Simulate a new page with its own module state, retaining only browser storage.
function openPage() {
  jest.resetModules()
  const { db } = require('./dexie') as typeof import('./dexie')
  const { filteredGalleryPage } =
    require('./galleryIndex') as typeof import('./galleryIndex')
  connections.push(db)
  const read = jest.fn((row) => row)
  db.completed.hook('reading', read)
  return { db, read, favorites: () => filteredGalleryPage(query) }
}

async function populate() {
  const page = openPage()
  await page.db.completed.bulkAdd(
    Array.from({ length: 70 }, (_, i) => ({
      jobId: 'image-' + i,
      timestamp: i,
      favorited: i % 2 === 0,
      model: 'classic',
      source_mask: 'private-mask',
      base64String: 'private-image',
      thumbnail: 'private-preview',
      prompt: 'private-prompt'
    }))
  )
  expect((await page.favorites()).totalImages).toBe(35)
  return page
}

afterEach(async () => {
  for (const db of connections.splice(0)) db.close()
  localStorage.clear()
  await Dexie.delete('imageHorde')
  await Dexie.delete('ArtBotGalleryCache')
})

it('loads only the requested records after a reload and never caches media', async () => {
  await populate()
  const page = openPage()
  const result = await page.favorites()
  expect(result.totalImages).toBe(35)
  expect(result.images.map((row: any) => row.id)).toEqual([69, 67])
  expect(page.read).toHaveBeenCalledTimes(2)
  const cache = new Dexie('ArtBotGalleryCache')
  connections.push(cache)
  await cache.open()
  const snapshot = await cache.table('snapshots').get(0)
  expect(snapshot.entries).toHaveLength(70)
  expect(JSON.stringify(snapshot)).not.toContain('private-')
})

it('replays edits made without a gallery, then reuses the refreshed snapshot', async () => {
  await populate()
  const { db } = openPage()
  await db.completed.update(69, { favorited: false })
  await db.completed.delete(67)
  await db.completed.add({ jobId: 'new', timestamp: 100, favorited: true })
  const page = openPage()
  const result = await page.favorites()
  expect(result.totalImages).toBe(34)
  expect(result.images.map((row: any) => row.id)).toEqual([71, 65])
  expect(page.read.mock.calls.length).toBeLessThanOrEqual(5)
  const again = openPage()
  expect((await again.favorites()).totalImages).toBe(34)
  expect(again.read).toHaveBeenCalledTimes(2)
})

it('re-reads the committed value after a transaction rolls back', async () => {
  const { db } = await populate()
  await expect(
    db.transaction('rw', db.completed, async () => {
      await db.completed.update(69, { favorited: false })
      throw new Error('abort')
    })
  ).rejects.toThrow('abort')
  const page = openPage()
  const result = await page.favorites()
  expect(result.totalImages).toBe(35)
  expect(result.images[0].id).toBe(69)
  expect(page.read.mock.calls.length).toBeLessThanOrEqual(3)
})

it('rebuilds once after a large replacement with the same number of images', async () => {
  const { db } = await populate()
  const rows = Array.from({ length: 150 }, (_, i) => ({
    id: i + 1,
    jobId: 'new-' + i,
    timestamp: i,
    favorited: true
  }))
  await db.completed.bulkPut(rows)
  expect((await openPage().favorites()).totalImages).toBe(150)
  await db.completed.bulkPut(rows.map((row) => ({ ...row, favorited: false })))
  const page = openPage()
  expect((await page.favorites()).totalImages).toBe(0)
  expect(page.read).toHaveBeenCalledTimes(150)
  const again = openPage()
  expect((await again.favorites()).totalImages).toBe(0)
  expect(again.read).not.toHaveBeenCalled()
})

it('ignores the old snapshot after a restore with reused keys', async () => {
  await populate()
  localStorage.setItem(
    'ArtBotLibrarySelection',
    JSON.stringify({
      name: 'imageHorde',
      generation: 'restored'
    })
  )
  const page = openPage()
  await page.favorites()
  expect(page.read).toHaveBeenCalledTimes(72)
})

it('rebuilds when the cache is lost and still filters with storage unavailable', async () => {
  await populate()
  await Dexie.delete('ArtBotGalleryCache')
  const page = openPage()
  expect((await page.favorites()).totalImages).toBe(35)
  expect(page.read).toHaveBeenCalledTimes(72)
  const write = jest
    .spyOn(Storage.prototype, 'setItem')
    .mockImplementation(() => {
      throw new Error('quota exceeded')
    })
  try {
    await page.db.completed.update(69, { favorited: false })
    expect((await openPage().favorites()).totalImages).toBe(34)
  } finally {
    write.mockRestore()
  }
})
