import { useModal } from '@ebay/nice-modal-react'
import ImageModal from 'app/_modules/ImageModal'
import { getImageDetails } from 'app/_db/completedImages'
import { getPendingJobById } from 'app/_db/pendingJobs'
import { useCallback, useEffect, useState } from 'react'
import { setImageDetailsModalOpen } from 'app/_store/appStore'

const usePendingImageModal = () => {
  const imagePreviewModal = useModal(ImageModal)
  const [imageIdx, setImageIdx] = useState(0)
  const [imagesList, setImagesList] = useState<any[]>([])
  const [selectedCard, setSelectedCard] = useState<any>(null)
  const [imageDetails, setImageDetails] = useState<any>(null)

  const handleClose = () => {
    setImageIdx(0)
    setImagesList([])
    setSelectedCard(null)
    setImageDetails(null)
    setImageDetailsModalOpen(false)
  }

  const handleLoadNext = useCallback(() => {
    if (imagesList.length === 0) {
      return
    }

    let newIdx = imageIdx + 1
    if (newIdx > imagesList.length - 1) {
      return
    }

    setImageIdx(newIdx)
    setSelectedCard(imagesList[newIdx])
  }, [imageIdx, imagesList])

  const handleLoadPrev = useCallback(() => {
    if (imagesList.length === 0) {
      return
    }

    let newIdx = imageIdx - 1
    if (newIdx < 0) {
      return
    }

    setImageIdx(newIdx)
    setSelectedCard(imagesList[newIdx])
  }, [imageIdx, imagesList])

  const showImageModal = ({
    images,
    jobId
  }: {
    images: any[]
    jobId: string
  }) => {
    if (!Array.isArray(images) || images.length === 0) return
    setImagesList(images)

    images.forEach((item: any, i: number) => {
      if (item.jobId === jobId) {
        setImageIdx(i)
        setSelectedCard(item)
      }
    })
  }

  useEffect(() => {
    if (!selectedCard?.deferred && !selectedCard?.hordeRequestId) {
      setImageDetails(selectedCard)
      return
    }
    let active = true
    const resolveCard = async () => {
      const card = selectedCard.deferred
        ? await getPendingJobById(selectedCard.id)
        : selectedCard
      return card?.hordeRequestId ? getImageDetails(card.jobId) : card
    }
    resolveCard()
      .then((image) => {
        if (active && image) setImageDetails(image)
      })
      .catch(() => {
        // Keep the previous image open if the next card could not be read.
      })
    return () => {
      active = false
    }
  }, [selectedCard])

  const loadModal = useCallback(() => {
    if (!imageDetails) return

    imagePreviewModal.show({
      handleClose,
      handleLoadNext,
      handleLoadPrev,
      imageDetails
    })

    setImageDetailsModalOpen(true)
  }, [handleLoadNext, handleLoadPrev, imageDetails, imagePreviewModal])

  useEffect(() => {
    if (!imageDetails) return
    loadModal()

    // DO NOT ADD "loadModal()" to this dep array. Otherwise we get a render loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [imageDetails])

  return [showImageModal]
}

export default usePendingImageModal
