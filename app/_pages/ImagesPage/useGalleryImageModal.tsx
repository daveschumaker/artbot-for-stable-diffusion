import { useEffect, useState } from 'react'
import NiceModal from '@ebay/nice-modal-react'
import type { GalleryPreview } from 'app/_db/galleryPreviews'
import { getImageDetails } from 'app/_utils/db'
import { showErrorToast } from 'app/_utils/notificationUtils'
import {
  setImageDetailsModalOpen,
  updateAdEventTimestamp
} from 'app/_store/appStore'

type Selection = { images: GalleryPreview[]; jobId: string }

export default function useGalleryImageModal(refresh: () => void) {
  const [selection, select] = useState<Selection | null>(null)

  useEffect(() => {
    if (!selection) return
    const { images, jobId } = selection
    const index = images.findIndex((image) => image.jobId === jobId)
    if (index < 0) return

    let active = true
    let remove: (() => void) | undefined
    setImageDetailsModalOpen(true)

    const cancel = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        active = false
        select(null)
      }
    }
    window.addEventListener('keydown', cancel)

    // Fetch just the requested original alongside the viewer module. Keep
    // the cursor ahead of outstanding reads when arrow keys repeat.
    const viewer = import('app/_modules/ImageModal')
    let cursor = index
    let request = 0
    async function show(i: number) {
      if (!active || !images[i]) return
      cursor = i
      const ticket = ++request
      const tile = images[i]
      try {
        const [{ default: ImageModal }, imageDetails] = await Promise.all([
          viewer,
          getImageDetails(tile.jobId)
        ])
        if (!active || ticket !== request) return
        if (imageDetails?.id !== tile.id) throw new Error('Image changed')
        window.removeEventListener('keydown', cancel)
        remove = () => NiceModal.remove(ImageModal)
        NiceModal.show(ImageModal, {
          imageDetails,
          handleLoadNext: () => show(cursor + 1),
          handleLoadPrev: () => show(cursor - 1),
          handleClose: () => {
            active = false
            select(null)
            updateAdEventTimestamp()
            refresh()
          }
        })
      } catch {
        if (!active || ticket !== request) return
        select(null)
        refresh()
        showErrorToast({ message: 'Unable to open this image. Try again.' })
      }
    }
    void show(index)

    return () => {
      active = false
      window.removeEventListener('keydown', cancel)
      remove?.()
      setImageDetailsModalOpen(false)
    }
  }, [selection, refresh])

  return select
}
