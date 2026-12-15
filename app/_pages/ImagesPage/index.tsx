'use client'

import { useCallback, useEffect, useReducer, type MouseEvent } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useStore } from 'statery'
import { trackEvent } from 'app/_api/telemetry'
import PageTitle from 'app/_components/PageTitle'
import Pagination from 'app/_components/Pagination'
import Spinner from 'app/_components/Spinner/spinner'
import { db } from 'app/_db/dexie'
import { onGalleryChange } from 'app/_db/galleryIndex'
import { useEffectOnce } from 'app/_hooks/useEffectOnce'
import { useLibraryReady } from 'app/_providers/LibraryRecovery'
import { useStartupReady } from 'app/_providers/StartupSync'
import { appInfoStore } from 'app/_store/appStore'
import GallerySelection, { useGallerySelection } from './GallerySelection'
import GalleryTiles from './GalleryTiles'
import GalleryToolbar, { describeFilter } from './GalleryToolbar'
import useGalleryImageModal from './useGalleryImageModal'
import useGalleryNavigation from './useGalleryNavigation'

// Let the route module start its guarded read during hydration. Only the
// public heading can render until library recovery has finished.
export default function ImagesPage() {
  const ready = useLibraryReady()
  return ready ? <Gallery /> : <PageTitle>Your images</PageTitle>
}

function Gallery() {
  const { imageDetailsModalOpen: viewerOpen } = useStore(appInfoStore)
  const [revision, refresh] = useReducer((n: number) => n + 1, 0)
  const showImage = useGalleryImageModal(refresh)
  const {
    page,
    requested,
    displayed,
    loading,
    grid,
    changeFilter,
    changeLayout,
    changeSort,
    handlers,
    pagination
  } = useGalleryNavigation(revision, viewerOpen)
  useStartupReady(!!page)

  const { ids, cancel, toggleMode, toggleImage, selectPage } =
    useGallerySelection(requested.filterType, requested.model)
  const { filterType, model, sort, offset, limit } = displayed
  const description = describeFilter(filterType, model)
  const total = page?.totalImages ?? 0

  useEffect(() => {
    // The viewer refreshes the gallery once on close.
    if (viewerOpen) return
    let frame = 0
    const unsubscribe = onGalleryChange(db, () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        refresh()
      })
    })
    return () => {
      unsubscribe()
      cancelAnimationFrame(frame)
    }
  }, [viewerOpen])

  useEffectOnce(() => {
    trackEvent({
      event: 'PAGE_VIEW',
      context: '/pages/images'
    })
  })

  const onImageClick = useCallback(
    (event: MouseEvent<HTMLElement>, id: number, jobId: string) => {
      if (ids) return toggleImage(id)
      if (
        !page ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return
      event.preventDefault()
      event.stopPropagation()
      showImage({ images: page.images, jobId })
    },
    [ids, page, showImage, toggleImage]
  )

  const pager = total > limit && <Pagination {...pagination} />

  return (
    <div className="relative" {...handlers}>
      <Head>
        <title>Your images - ArtBot for Stable Diffusion</title>
        <meta name="twitter:title" content="ArtBot - Your images" />
      </Head>
      <GalleryToolbar
        loading={loading}
        selecting={ids !== null}
        unfilteredCount={
          filterType === 'all' && !loading && !page?.loadFailed
            ? total
            : undefined
        }
        onToggleSelection={toggleMode}
        onFilter={changeFilter}
        onLayout={changeLayout}
        onSort={changeSort}
      />
      <div className="mb-2 text-sm">
        <strong>Important:</strong> All images persist within your local browser
        cache and are not stored on a remote server. Clearing your cache will{' '}
        <strong>delete</strong> all images.
      </div>
      {page && loading && (
        <span role="status" className="sr-only">
          Updating images…
        </span>
      )}
      <div aria-busy={loading} inert={loading}>
        <div className="flex flex-row justify-between w-full">
          {ids && page ? (
            <GallerySelection
              ids={ids}
              loading={loading}
              onCancel={cancel}
              onSelectAll={() => selectPage(page.images)}
            />
          ) : (
            total > 0 && (
              <div className="mb-2 text-sm text-teal-500">
                Showing {offset + 1} - {Math.min(offset + limit, total)} of{' '}
                <strong>{total}</strong> {description}
                images {sort === 'new' && '(↓ newest)'}
                {sort === 'old' && '(↓ oldest)'}
              </div>
            )
          )}
        </div>
        {page?.loadFailed && (
          <div role="alert">
            Unable to load your images.{' '}
            <button onClick={refresh}>Try again</button>
          </div>
        )}
        {page && !page.loadFailed && !page.images.length && (
          <div className="mt-2 mb-2">
            {filterType === 'all' ? (
              <>
                You haven&apos;t created any images yet.{' '}
                <Link href="/" className="text-cyan-400">
                  Why not create something?
                </Link>
              </>
            ) : (
              <>
                No {description}images found for this filter.{' '}
                <Link href="/images" className="text-cyan-400" onClick={cancel}>
                  Reset filter and show all images.
                </Link>
              </>
            )}
          </div>
        )}

        {!page && (
          <div style={{ height: '100vh' }}>
            <Spinner />
          </div>
        )}

        {pager}
        {page && (
          <GalleryTiles
            images={page.images}
            grid={grid}
            selection={ids}
            onImageClick={onImageClick}
          />
        )}
        {pager}
      </div>
    </div>
  )
}
