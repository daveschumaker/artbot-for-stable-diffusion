import type { MySubClassedDexie } from './dexie'
import { GalleryPreviews } from './galleryPreviews'

const row = (id: number) => ({
  id,
  jobId: 'job-' + id,
  thumbnail: 'thumb-' + id,
  base64String: 'original-' + id
})

function setup() {
  const bulkGet = jest.fn(async (ids: number[]) => ids.map(row))
  const library = { completed: { bulkGet } } as unknown as MySubClassedDexie
  const previews = new GalleryPreviews()
  return {
    previews,
    bulkGet,
    read: (ids: number[]) => previews.read(library, ids)
  }
}

it('evicts the least recently used tile and preserves requested order', async () => {
  const { previews, read, bulkGet } = setup()
  for (let id = 1; id <= 300; id++) previews.remember(row(id))
  await read([1])
  previews.remember(row(301))
  const tiles = await read([301, 2, 1])
  expect(tiles.map((item) => item.id)).toEqual([301, 2, 1])
  expect(bulkGet).toHaveBeenCalledTimes(1)
  expect(bulkGet).toHaveBeenCalledWith([2])
})

it('does not keep fallback originals or oversized thumbnails', async () => {
  const { previews, read, bulkGet } = setup()
  const fallback = previews.remember({ ...row(1), thumbnail: '' })
  expect(fallback.preview).toBe('original-1')
  previews.remember({ ...row(2), thumbnail: 'x'.repeat(5 * 1024 * 1024) })
  await read([1, 2])
  expect(bulkGet).toHaveBeenCalledWith([1, 2])
})

it('does not repopulate invalidated previews from a late database read', async () => {
  const { previews, read, bulkGet } = setup()
  const pending = read([1])
  previews.invalidate(1)
  previews.remember({ ...row(1), thumbnail: 'replacement' })
  await pending
  expect((await read([1]))[0].preview).toBe('replacement')
  previews.invalidate()
  await read([1])
  expect(bulkGet).toHaveBeenCalledTimes(2)
})
