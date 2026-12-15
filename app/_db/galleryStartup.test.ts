/**
 * @jest-environment ./test-utils/jsdomWithIndexedDb.js
 */
import 'fake-indexeddb/auto'
import Dexie from 'dexie'

let db: typeof import('./dexie').db

async function openGallery(seed = true) {
  jest.resetModules()
  db = (require('./dexie') as typeof import('./dexie')).db
  if (seed) {
    await db.completed.bulkAdd([
      { jobId: 'a', timestamp: 1, thumbnail: 'first' },
      { jobId: 'b', timestamp: 2, thumbnail: 'second' }
    ])
  }
  const startup =
    require('./galleryStartup') as typeof import('./galleryStartup')
  const count = jest.spyOn(db.completed, 'count')
  const query = startup.galleryQuery('', 50, null)
  return { ...startup, count, query }
}

afterEach(async () => {
  db.close()
  localStorage.clear()
  await Dexie.delete('imageHorde')
})

it('ignores database creation but observes the first saved image', async () => {
  const { prepareInitialGallery, readGalleryPage, count, query } =
    await openGallery(false)
  const { onGalleryChange } =
    require('./galleryIndex') as typeof import('./galleryIndex')
  const changed = jest.fn()
  let unsubscribe: (() => void) | undefined
  // The UI can mount after the connection exists but before creation commits.
  db.on('populate', () => {
    unsubscribe = onGalleryChange(db, changed)
  })
  prepareInitialGallery()
  try {
    expect((await readGalleryPage(query)).totalImages).toBe(0)
    expect(count).toHaveBeenCalledTimes(1)
    expect(changed).not.toHaveBeenCalled()
    await db.completed.add({ jobId: 'new', timestamp: 1 })
    expect(changed).toHaveBeenCalledTimes(1)
  } finally {
    unsubscribe?.()
  }
})

it('hands the in-flight read to the gallery once and ignores late startup calls', async () => {
  const { prepareInitialGallery, readGalleryPage, count, query } =
    await openGallery()
  prepareInitialGallery()
  expect(count).toHaveBeenCalledTimes(1)
  prepareInitialGallery()
  const page = await readGalleryPage(query)
  expect(page.images.map((row) => row.jobId)).toEqual(['b', 'a'])
  prepareInitialGallery()
  expect(count).toHaveBeenCalledTimes(1)
  await readGalleryPage(query)
  expect(count).toHaveBeenCalledTimes(2)
})

it('uses saved sort and page size but never serves them for a different query', async () => {
  const { prepareInitialGallery, readGalleryPage, count, query } =
    await openGallery()
  localStorage.setItem('imagePageSort', 'old')
  localStorage.setItem('appConfig', JSON.stringify({ imagesPerPage: 1 }))
  prepareInitialGallery()
  const page = await readGalleryPage(query)
  expect(page.images.map((row) => row.jobId)).toEqual(['b', 'a'])
  expect(count).toHaveBeenCalledTimes(2)
})

it('drops a prepared page after a same-size edit before mount', async () => {
  const { prepareInitialGallery, readGalleryPage, count, query } =
    await openGallery()
  prepareInitialGallery()
  await db.completed.update(2, { thumbnail: 'changed' })
  const page = await readGalleryPage(query)
  expect(page.images[0].preview).toBe('changed')
  expect(count).toHaveBeenCalledTimes(2)
})

it('leaves the library alone while preference recovery is pending', async () => {
  const { prepareInitialGallery, readGalleryPage, count, query } =
    await openGallery()
  const key = 'ArtBotLibrarySelection:transition'
  localStorage.setItem(key, 'interrupted')
  prepareInitialGallery()
  expect(count).not.toHaveBeenCalled()
  localStorage.removeItem(key)
  expect((await readGalleryPage(query)).totalImages).toBe(2)
  expect(count).toHaveBeenCalledTimes(1)
})

it('retries a failed speculative read through the normal gallery path', async () => {
  const { prepareInitialGallery, readGalleryPage, count, query } =
    await openGallery()
  count.mockImplementationOnce(() => Promise.reject(new Error('unavailable')))
  prepareInitialGallery()
  expect((await readGalleryPage(query)).totalImages).toBe(2)
  expect(count).toHaveBeenCalledTimes(2)
})
