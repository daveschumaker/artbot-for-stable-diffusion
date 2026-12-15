import { backupBusy, libraryStorage, selection } from 'app/_backup/platform'
import AppSettings from 'app/_data-models/AppSettings'
import { db } from './dexie'
import { galleryPreviewPage, galleryPreviews } from './galleryIndex'

export function galleryQuery(
  search: string,
  limit: number,
  savedSort: string | null
) {
  const params = new URLSearchParams(search)
  const model = params.get('model') || ''
  const offset = Number(params.get('offset'))
  return {
    limit,
    offset: Number.isSafeInteger(offset) && offset > 0 ? offset : 0,
    sort: params.get('sort') || savedSort || 'new',
    filterType: params.get('filter') || (model ? 'model' : 'all'),
    model
  }
}

type Query = ReturnType<typeof galleryQuery>
type Page = Awaited<ReturnType<typeof galleryPreviewPage>>
let started = false
let initial: ((query: Query) => Promise<Page | undefined>) | undefined

// Only a direct gallery visit starts this read. A late chunk must never
// start a second query after the gallery has already requested its page.
export function prepareInitialGallery() {
  if (started || initial || backupBusy()) return
  const selected = selection()
  if (db.name !== (selected?.name ?? 'imageHorde')) return
  const query = galleryQuery(
    window.location.search,
    AppSettings.get('imagesPerPage') || 50,
    libraryStorage.getItem('imagePageSort')
  )
  const previews = galleryPreviews()
  const revision = previews.revision
  const result = galleryPreviewPage(query).catch(() => undefined)
  initial = async (requested) => {
    if (
      requested.filterType !== query.filterType ||
      requested.model !== query.model ||
      requested.sort !== query.sort ||
      requested.limit !== query.limit ||
      requested.offset !== query.offset
    )
      return
    const page = await result
    // Writes (including other tabs) and library closes invalidate previews.
    // Never publish a page from a previous library or an interrupted restore.
    const current = selection()
    if (
      previews !== galleryPreviews() ||
      previews.revision !== revision ||
      backupBusy() ||
      current?.name !== selected?.name ||
      current?.generation !== selected?.generation
    )
      return
    return page
  }
}

export async function readGalleryPage(query: Query) {
  started = true
  const take = initial
  initial = undefined
  if (take) {
    const page = await take(query)
    if (page) return page
  }
  return galleryPreviewPage(query)
}
