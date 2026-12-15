import {
  autoUpdate,
  computePosition,
  flip,
  offset,
  shift
} from '@floating-ui/dom'
import { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import styles from 'app/_components/TooltipComponent/tooltip.module.css'
import type { GalleryPreview } from 'app/_db/galleryPreviews'

export default function GalleryTooltip({
  image,
  anchor
}: {
  image: GalleryPreview
  anchor: HTMLElement
}) {
  const ref = useRef<HTMLDivElement>(null)

  // The grid owns visibility. Only track position while a tile is active,
  // including when the user scrolls or its thumbnail finishes decoding.
  useLayoutEffect(() => {
    const tip = ref.current!
    return autoUpdate(anchor, tip, () => {
      void computePosition(anchor, tip, {
        strategy: 'fixed',
        placement: 'bottom',
        middleware: [offset(10), flip(), shift({ padding: 8 })]
      }).then(({ x, y }) => {
        if (!tip.isConnected) return
        Object.assign(tip.style, {
          left: `${x}px`,
          top: `${y}px`,
          visibility: 'visible'
        })
      })
    })
  }, [anchor])

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      data-gallery-tooltip
      className={`${styles['tooltip-wrapper']} pointer-events-none fixed top-0 left-0 rounded bg-[#222] px-4 py-2 text-white opacity-90`}
      style={{ visibility: 'hidden' }}
    >
      <div className={`${styles.tooltip} font-mono text-xs break-words`}>
        <div className="mb-2">{image.prompt}</div>
        {image.model && <div>Model: {image.model}</div>}
        <div>Sampler: {image.sampler}</div>
      </div>
    </div>,
    document.body
  )
}
