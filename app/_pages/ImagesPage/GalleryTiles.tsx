import {
  memo,
  startTransition,
  useEffect,
  useState,
  type MouseEvent,
  type ReactNode
} from 'react'
import dynamic from 'next/dynamic'
import isMobile from 'is-mobile'
import { IconCircleCheck, IconInfoCircleFilled } from '@tabler/icons-react'
import MasonryLayout, { masonryColumns } from 'app/_modules/MasonryLayout'
import GalleryImageLink from './GalleryImageLink'
import Image from './Image'
import styles from './galleryTiles.module.css'

import type { GalleryPreview } from 'app/_db/galleryPreviews'

const GalleryTooltip = dynamic(() => import('./GalleryTooltip'), {
  // Never suspend the gallery while a first hover is downloading.
  loading: () => null
})

// Delegate to one container so moving between tiles doesn't rerender the
// grid. Keep the original image identity across changes of page or filter.
function TileGroup({
  children,
  images,
  showTooltips
}: {
  children: ReactNode
  images: GalleryPreview[]
  showTooltips: boolean
}) {
  const [active, setActive] = useState<{
    index: number
    jobId: string
    anchor: HTMLElement
  }>()
  function show(target: EventTarget) {
    if (!showTooltips || !(target instanceof Element)) return
    const anchor = target.closest<HTMLElement>('[data-gallery-index]')
    if (!anchor) return
    const index = Number(anchor.dataset.galleryIndex)
    const image = images[index]
    if (image) setActive({ index, jobId: image.jobId, anchor })
  }
  return (
    <div
      className="relative mt-4 flex flex-wrap justify-center gap-3 md:justify-start"
      onPointerOver={(event) => {
        if (event.pointerType !== 'touch') show(event.target)
      }}
      onPointerOut={(event) => {
        const tile = (event.target as Element).closest('[data-gallery-index]')
        if (
          event.relatedTarget instanceof Node &&
          tile?.contains(event.relatedTarget)
        )
          return
        setActive(undefined)
      }}
      onFocus={(event) => show(event.target)}
      onBlur={() => setActive(undefined)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setActive(undefined)
      }}
    >
      {children}
      {active && images[active.index]?.jobId === active.jobId && (
        <GalleryTooltip
          key={active.jobId}
          image={images[active.index]}
          anchor={active.anchor}
        />
      )}
    </div>
  )
}

interface GalleryTilesProps {
  images: GalleryPreview[]
  grid: boolean
  selection: ReadonlySet<number> | null
  onImageClick: (
    event: MouseEvent<HTMLElement>,
    id: number,
    jobId: string
  ) => void
}

const gap = 8
const squareSize = 180
const maxTileWidth = 300

// Local data URLs can load even on lazy images. Mount enough complete rows
// for the first viewport before handing the rest of the page to React.
function firstViewport(
  images: GalleryPreview[],
  grid: boolean,
  maxColumnWidth: number
) {
  if (typeof window === 'undefined' || document.hidden || window.scrollY)
    return images.length

  const width = window.innerWidth
  const height = window.innerHeight
  if (grid) {
    // The square grid wraps 180px tiles with a 12px gap.
    const columns = Math.max(
      1,
      Math.floor((Math.min(width, 1400) + 12) / (squareSize + 12))
    )
    return columns * Math.ceil(height / squareSize)
  }

  const columns = masonryColumns(width)
  // ContentWrapper has 16px padding on each side.
  const tileWidth = Math.min(
    maxColumnWidth,
    (width - 32 - (columns - 1) * gap) / columns
  )
  const heights = Array<number>(columns).fill(0)
  for (let i = 0; i < images.length; i++) {
    const image = images[i]
    if (image.width && image.height)
      heights[i % columns] += tileWidth * (image.height / image.width) + gap
    if ((i + 1) % columns === 0 && Math.min(...heights) >= height) return i + 1
  }
  return images.length
}

function GalleryTiles({
  images,
  grid,
  selection,
  onImageClick
}: GalleryTilesProps) {
  // Percentage-width images in a shrink-to-fit flexbox otherwise start at
  // 0 × 0. Size columns from the entire page before decoding any previews.
  const maxColumnWidth =
    grid || !images.length
      ? maxTileWidth
      : Math.min(
          maxTileWidth,
          Math.max(...images.map((image) => image.width || maxTileWidth))
        )
  const [initial, setInitial] = useState(() => {
    const count = firstViewport(images, grid, maxColumnWidth)
    return count < images.length ? { images, grid, count } : null
  })
  useEffect(() => {
    if (!initial) return
    const frame = requestAnimationFrame(() => {
      startTransition(() => setInitial(null))
    })
    return () => cancelAnimationFrame(frame)
  }, [initial])

  // The viewer, selection and pagination always use the entire page. Only
  // shorten the first render, never a filter change or a refreshed page.
  const selecting = selection !== null
  const visible =
    initial?.images === images && initial.grid === grid && !selecting
      ? images.slice(0, initial.count)
      : images
  const showTooltips = !isMobile()
  const tiles = visible.map((image, index) => {
    const selected = selection?.has(image.id)
    // Reuse the stateless tile and link by position. Key the preview itself
    // by job so a newly assigned link never shows the old job's pixels.
    return (
      <div
        key={index}
        className={image.favorited ? `relative ${styles.favorite}` : 'relative'}
        data-gallery-index={index}
      >
        <GalleryImageLink
          href={`/image/${image.jobId}`}
          selecting={selecting}
          onClick={(e) => onImageClick(e, image.id, image.jobId)}
          tabIndex={0}
        >
          {grid && showTooltips && (
            <IconInfoCircleFilled className="ml-1 text-teal-500" size={20} />
          )}
          <Image
            key={image.jobId}
            id={'image_' + image.id}
            preview={image.preview}
            width={image.width}
            height={image.height}
            loading={index < 4 ? 'eager' : 'lazy'}
            grid={grid}
            alt={image.prompt}
          />
          {selected && (
            <div className="absolute inset-0 bg-[gray] opacity-60" />
          )}
          {selecting && (
            <IconCircleCheck
              className="absolute bottom-1 right-1"
              fill={selected ? 'blue' : 'none'}
              stroke={selected ? 'white' : undefined}
            />
          )}
        </GalleryImageLink>
      </div>
    )
  })

  return (
    <TileGroup images={images} showTooltips={showTooltips}>
      {grid ? (
        tiles
      ) : (
        <MasonryLayout gap={gap} maxColumnWidth={maxColumnWidth}>
          {tiles}
        </MasonryLayout>
      )}
    </TileGroup>
  )
}

export default memo(GalleryTiles)
