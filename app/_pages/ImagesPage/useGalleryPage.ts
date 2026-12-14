import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { fetchGalleryPage } from 'app/_utils/db'

function galleryUrl(query: URLSearchParams) {
  return query.size ? `?${query}` : window.location.pathname
}

function galleryQuery(search: string, limit: number, savedSort: string | null) {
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

async function readPage(query: ReturnType<typeof galleryQuery>) {
  try {
    const { images, totalImages } = await fetchGalleryPage(query)
    return { images, totalImages, loadFailed: false }
  } catch {
    return { images: [], totalImages: 0, loadFailed: true }
  }
}

export default function useGalleryPage(
  limit: number,
  savedSort: string | null,
  revision: number
) {
  const search = useSearchParams()?.toString() ?? ''
  const query = useMemo(
    () => galleryQuery(search, limit, savedSort),
    [search, limit, savedSort]
  )
  const [page, setPage] = useState<
    Awaited<ReturnType<typeof readPage>> & {
      query: typeof query
    }
  >()
  const pending = useRef<{
    search: string
    revision: number
    result: ReturnType<typeof readPage>
  } | null>(null)

  // Start the IndexedDB read in the click handler, in parallel with the
  // history update. Back, Forward and external changes use the same effect.
  const navigate = useCallback(
    (params: URLSearchParams) => {
      const next = params.toString()
      if (next === search) return
      pending.current = {
        search: next,
        revision,
        result: readPage(galleryQuery(next, limit, savedSort))
      }
      window.history.pushState(null, '', galleryUrl(params))
    },
    [search, revision, limit, savedSort]
  )

  useEffect(() => {
    let active = true
    const request = pending.current
    pending.current = null
    const result =
      request?.search === search && request.revision === revision
        ? request.result
        : readPage(query)
    result.then((next) => {
      if (
        !active ||
        new URLSearchParams(window.location.search).toString() !== search
      )
        return
      if (
        !next.loadFailed &&
        query.offset &&
        query.offset >= next.totalImages
      ) {
        const params = new URLSearchParams(search)
        const last =
          Math.max(0, Math.ceil(next.totalImages / limit) - 1) * limit
        if (last) params.set('offset', String(last))
        else params.delete('offset')
        window.history.replaceState(null, '', galleryUrl(params))
        return
      }
      // Counts, ordering and tiles always describe the same completed read.
      setPage({ ...next, query })
    })
    return () => {
      active = false
    }
  }, [search, query, limit, revision])

  return {
    search,
    navigate,
    page,
    loading: page?.query !== query,
    changingFilter:
      page &&
      (page.query.filterType !== query.filterType ||
        page.query.model !== query.model),
    displayed: page?.query ?? query
  }
}
