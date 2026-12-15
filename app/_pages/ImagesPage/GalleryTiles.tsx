import { memo, useState, type MouseEvent, type ReactNode } from 'react'
import dynamic from 'next/dynamic'
import isMobile from 'is-mobile'
import { IconCircleCheck, IconInfoCircleFilled } from '@tabler/icons-react'
import MasonryLayout from 'app/_modules/MasonryLayout'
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
  selecting: boolean
  selection: number[]
  onImageClick: (
    event: MouseEvent<HTMLElement>,
    id: number,
    jobId: string
  ) => void
}

function GalleryTiles({
  images,
  grid,
  selecting,
  selection,
  onImageClick
}: GalleryTilesProps) {
  const showTooltips = !isMobile()
  const tiles = images.map((image, index) => {
    const selected = selecting && selection.includes(image.id)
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
      {grid ? tiles : <MasonryLayout gap={8}>{tiles}</MasonryLayout>}
    </TileGroup>
  )
}

export default memo(GalleryTiles)
