import { useEffect, useState } from 'react'
import NiceModal from '@ebay/nice-modal-react'
import type CreateImageRequest from 'app/_data-models/CreateImageRequest'
import { showErrorToast } from 'app/_utils/notificationUtils'
import {
  setImageDetailsModalOpen,
  updateAdEventTimestamp
} from 'app/_store/appStore'

type Selection = { images: CreateImageRequest[]; jobId: string }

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
      if (event.key === 'Escape') select(null)
    }
    window.addEventListener('keydown', cancel)

    import('app/_modules/ImageModal')
      .then(({ default: ImageModal }) => {
        // Another tile, Escape or navigation can supersede a slow download.
        if (!active) return
        window.removeEventListener('keydown', cancel)
        remove = () => NiceModal.remove(ImageModal)
        function show(i: number) {
          if (!active || !images[i]) return
          NiceModal.show(ImageModal, {
            imageDetails: images[i],
            handleLoadNext: () => show(i + 1),
            handleLoadPrev: () => show(i - 1),
            handleClose: () => {
              select(null)
              updateAdEventTimestamp()
              refresh()
            }
          })
        }
        show(index)
      })
      .catch(() => {
        if (!active) return
        select(null)
        showErrorToast({ message: 'Unable to open this image. Try again.' })
      })

    return () => {
      active = false
      window.removeEventListener('keydown', cancel)
      remove?.()
      setImageDetailsModalOpen(false)
    }
  }, [selection, refresh])

  return select
}
