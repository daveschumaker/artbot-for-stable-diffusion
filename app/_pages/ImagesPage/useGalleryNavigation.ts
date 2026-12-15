import { useCallback, useEffect, useState } from 'react'
import { useSwipeable } from 'react-swipeable'
import { trackEvent } from 'app/_api/telemetry'
import { libraryStorage } from 'app/_backup/platform'
import AppSettings from 'app/_data-models/AppSettings'
import useGalleryPage from './useGalleryPage'

function trackChoice(action: string) {
  trackEvent({ event: 'MENU_CLICK', action, context: '/pages/images' })
}

export default function useGalleryNavigation(
  revision: number,
  viewerOpen: boolean
) {
  const limit = AppSettings.get('imagesPerPage') || 50
  const [savedSort] = useState(() => libraryStorage.getItem('imagePageSort'))
  const [grid, setGrid] = useState(
    () => libraryStorage.getItem('showLayout') === 'grid'
  )
  const { search, navigate, ...gallery } = useGalleryPage(
    limit,
    savedSort,
    revision
  )
  const { page, displayed, loading } = gallery
  const total = page?.totalImages ?? 0
  const currentPage = Math.floor(displayed.offset / limit) + 1

  function changeFilter(filter: string) {
    const query = new URLSearchParams(search)
    query.delete('model')
    query.delete('offset')
    if (filter === 'all') query.delete('filter')
    else query.set('filter', filter)
    navigate(query)
  }

  function changeSort(sort: 'new' | 'old') {
    libraryStorage.setItem('imagePageSort', sort)
    const query = new URLSearchParams(search)
    query.set('sort', sort)
    navigate(query)
    trackChoice(`sort_${sort}`)
  }

  function changeLayout(layout: 'grid' | 'layout') {
    setGrid(layout === 'grid')
    libraryStorage.setItem('showLayout', layout)
    trackChoice(`${layout}_view`)
  }

  // Page links, keyboard shortcuts and swipes share the same bounds and
  // navigation guards. The viewer owns the arrow keys while it is open.
  const goToPage = useCallback(
    (number: number, direction?: 'prev' | 'next') => {
      const offset = (number - 1) * limit
      if (loading || viewerOpen || offset < 0 || offset >= total) return
      if (direction) {
        trackEvent({
          event: 'LOAD_MORE_IMAGES_CLICK',
          context: '/pages/images',
          data: { range: `${direction} - ${offset}` }
        })
      }
      const query = new URLSearchParams(search)
      query.set('offset', String(offset))
      window.scrollTo(0, 0)
      navigate(query)
    },
    [limit, loading, viewerOpen, total, search, navigate]
  )

  const step = useCallback(
    (direction: 'prev' | 'next') =>
      goToPage(currentPage + (direction === 'prev' ? -1 : 1), direction),
    [currentPage, goToPage]
  )

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'ArrowLeft') step('prev')
      if (event.key === 'ArrowRight') step('next')
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [step])

  const handlers = useSwipeable({
    onSwipedLeft: () => {
      if (AppSettings.get('enableGallerySwipe') !== false) step('next')
    },
    onSwipedRight: () => {
      if (AppSettings.get('enableGallerySwipe') !== false) step('prev')
    },
    preventScrollOnSwipe: true,
    swipeDuration: 250,
    trackTouch: true,
    delta: 35
  })

  return {
    ...gallery,
    grid,
    handlers,
    changeFilter,
    changeLayout,
    changeSort,
    pagination: {
      currentPage,
      pageSize: limit,
      totalCount: total,
      onPageChange: goToPage
    }
  }
}
