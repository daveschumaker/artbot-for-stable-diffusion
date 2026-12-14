import { memo, type MouseEvent } from 'react'
import isMobile from 'is-mobile'
import { IconCircleCheck, IconInfoCircleFilled } from '@tabler/icons-react'
import { Tooltip } from 'react-tooltip'
import 'react-tooltip/dist/react-tooltip.css'
import tooltipStyles from 'app/_components/TooltipComponent/tooltip.module.css'
import MasonryLayout from 'app/_modules/MasonryLayout'
import GalleryImageLink from './GalleryImageLink'
import Image from './Image'
import styles from './galleryTiles.module.css'

type GalleryImage = {
  id: string
  jobId: string
  favorited: boolean
  base64String: string
  thumbnail?: string
  width?: number
  height?: number
  prompt: string
  sampler: string
  models?: string[]
}

interface GalleryTilesProps {
  images: GalleryImage[]
  grid: boolean
  selecting: boolean
  selection: string[]
  onImageClick: (
    event: MouseEvent<HTMLElement>,
    id: string,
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
            preview={image.thumbnail || image.base64String}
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
    <>
      <div className="relative mt-4 flex flex-wrap justify-center gap-3 md:justify-start">
        {grid ? tiles : <MasonryLayout gap={8}>{tiles}</MasonryLayout>}
      </div>
      {showTooltips && tiles.length > 0 && (
        <Tooltip
          anchorSelect="[data-gallery-index]"
          className={tooltipStyles['tooltip-wrapper']}
          place="bottom"
          render={({ activeAnchor }) => {
            const image = images[Number(activeAnchor?.dataset.galleryIndex)]
            if (!image) return null
            return (
              <div
                className={`${tooltipStyles.tooltip} font-mono text-xs break-words`}
              >
                <div className="mb-2">{image.prompt}</div>
                {image.models && <div>Model: {image.models[0]}</div>}
                <div>Sampler: {image.sampler}</div>
              </div>
            )
          }}
        />
      )}
    </>
  )
}

export default memo(GalleryTiles)
