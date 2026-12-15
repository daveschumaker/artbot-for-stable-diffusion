import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { useSearchParams } from 'next/navigation'
import { basePath } from 'BASE_PATH'
import {
  galleryQuery,
  prepareInitialGallery,
  readGalleryPage
} from 'app/_db/galleryStartup'

// Start reading as soon as the gallery route module runs, before React
// mounts the page. A prefetch on a different route must not open a library.
if (typeof window !== 'undefined') {
  const path = window.location.pathname
  if (path === basePath + '/images' || path === basePath + '/images/') {
    try {
      prepareInitialGallery()
    } catch {
      // The mounted reader handles unavailable storage and offers retry.
    }
  }
}

function galleryUrl(query: URLSearchParams) {
  return query.size ? `?${query}` : window.location.pathname
}

async function readPage(query: ReturnType<typeof galleryQuery>) {
  try {
    const { images, totalImages } = await readGalleryPage(query)
    return { images, totalImages, loadFailed: false }
  } catch {
    return { images: [], totalImages: 0, loadFailed: true }
  }
}

type Query = ReturnType<typeof galleryQuery>
type Snapshot = {
  search: string
  query: Query
  page?: Awaited<ReturnType<typeof readPage>> & { query: Query }
}

function currentSearch() {
  return new URLSearchParams(window.location.search).toString()
}

// Each mounted gallery owns one reader. Publish completed IndexedDB results
// directly to React without waiting for Next's search params to catch up.
function createGalleryReader() {
  let snapshot: Snapshot | undefined
  let active: { revision: number; savedSort: string | null } | undefined
  const listeners = new Set<() => void>()
  function publish(next: Snapshot) {
    snapshot = next
    listeners.forEach((notify) => notify())
  }

  function load(
    search: string,
    limit: number,
    savedSort: string | null,
    revision: number
  ) {
    const previous =
      snapshot?.search === search &&
      snapshot.query.limit === limit &&
      active?.savedSort === savedSort
        ? snapshot.query
        : undefined
    if (previous && active?.revision === revision) return

    const request = { revision, savedSort }
    active = request
    const path = window.location.pathname
    const query = previous ?? galleryQuery(search, limit, savedSort)
    const result = readPage(query)
    // Same-query refreshes leave the current page interactive.
    if (!previous) publish({ search, query, page: snapshot?.page })

    result.then((next) => {
      if (active !== request) return
      if (
        !listeners.size ||
        window.location.pathname !== path ||
        currentSearch() !== search
      ) {
        active = undefined
        return
      }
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
        load(params.toString(), limit, savedSort, revision)
        return
      }
      publish({ search, query, page: { ...next, query } })
    })
  }

  return {
    load,
    read: () => snapshot,
    subscribe(notify: () => void) {
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
      }
    }
  }
}

export default function useGalleryPage(
  limit: number,
  savedSort: string | null,
  revision: number
) {
  const routeSearch = useSearchParams()?.toString() ?? ''
  const [reader] = useState(createGalleryReader)
  const snapshot = useSyncExternalStore(
    reader.subscribe,
    reader.read,
    reader.read
  )
  const loadCurrent = useCallback(() => {
    reader.load(currentSearch(), limit, savedSort, revision)
  }, [reader, limit, savedSort, revision])

  const navigate = useCallback(
    (params: URLSearchParams) => {
      if (params.toString() === currentSearch()) return
      window.history.pushState(null, '', galleryUrl(params))
      loadCurrent()
    },
    [loadCurrent]
  )

  // Browser history can move again before a router transition commits.
  // Always use the address bar and coalesce notifications for the same read.
  useEffect(() => {
    const path = window.location.pathname
    const onPopState = () => {
      if (window.location.pathname === path) loadCurrent()
    }
    loadCurrent()
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [routeSearch, loadCurrent])

  const search = snapshot?.search ?? routeSearch
  const query = snapshot?.query ?? galleryQuery(search, limit, savedSort)
  const page = snapshot?.page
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
