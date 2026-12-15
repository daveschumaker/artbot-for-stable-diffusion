import { useCallback, useEffect, useState } from 'react'
import { useModal } from '@ebay/nice-modal-react'
import { IconTrash } from '@tabler/icons-react'
import { trackEvent } from 'app/_api/telemetry'
import FloatingActionButton from 'app/_components/FloatingActionButton/floatingActionButton'
import Spinner from 'app/_components/Spinner/spinner'
import TextButton from 'app/_components/TextButton'
import AppSettings from 'app/_data-models/AppSettings'
import type { GalleryPreview } from 'app/_db/galleryPreviews'
import ConfirmationModal from 'app/_modules/ConfirmationModal'
import Modal from 'app/_modules/Modal'
import { bulkDeleteImages, selectedGalleryImages } from 'app/_utils/db'
import { showErrorToast } from 'app/_utils/notificationUtils'

export function useGallerySelection(filter: string, model: string) {
  // null means browsing. An empty set means selection mode with no picks yet.
  const [ids, setIds] = useState<ReadonlySet<number> | null>(null)
  const cancel = useCallback(() => setIds(null), [])

  // Paging and sorting preserve the selection. A different filter or model
  // must never leave hidden images selected, including on history navigation.
  useEffect(cancel, [cancel, filter, model])

  const toggleImage = useCallback((id: number) => {
    setIds((current) => {
      if (!current) return null
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])

  function selectPage(images: GalleryPreview[]) {
    setIds((current) => {
      if (!current) return null
      const next = new Set(current)
      for (const { id } of images) next.add(id)
      return next
    })
  }

  return {
    ids,
    cancel,
    toggleMode: () => setIds((current) => (current ? null : new Set())),
    toggleImage,
    selectPage
  }
}

interface Props {
  ids: ReadonlySet<number>
  loading: boolean
  onCancel: () => void
  onSelectAll: () => void
}

export default function GallerySelection({
  ids,
  loading,
  onCancel,
  onSelectAll
}: Props) {
  const [downloading, setDownloading] = useState(false)
  const { show, visible, remove } = useModal(ConfirmationModal)
  const confirmDelete = useCallback(() => {
    if (!ids.size || loading || downloading || visible) return
    show({
      multiImage: ids.size > 1,
      closeModal: onCancel,
      onConfirmClick: async () => {
        await bulkDeleteImages(Array.from(ids))
        onCancel()
      }
    })
  }, [ids, loading, downloading, visible, show, onCancel])

  // The dialog lives in a portal and must close when selection ends.
  useEffect(() => {
    if (visible) return remove
  }, [visible, remove])

  useEffect(() => {
    // The open confirmation owns Enter and Escape until it closes.
    if (visible || loading || downloading) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onCancel()
      if (event.key === 'Enter' && !event.repeat) confirmDelete()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [loading, downloading, visible, onCancel, confirmDelete])

  async function download() {
    if (!ids.size || downloading) return
    setDownloading(true)
    try {
      const { downloadImages } = await import('app/_utils/imageUtils')
      await downloadImages({
        imageArray: selectedGalleryImages(Array.from(ids))
      })
    } catch (error) {
      showErrorToast({
        message: 'Unable to download images. ' + (error as Error).message
      })
      return
    } finally {
      setDownloading(false)
    }
    trackEvent({
      event: 'BULK_FILE_DOWNLOAD',
      context: '/pages/images',
      data: { numImages: ids.size }
    })
    onCancel()
  }

  return (
    <>
      <div className="mb-2 text-sm text-teal-500">selected ({ids.size})</div>
      <div className="flex max-w-[240px] flex-wrap justify-end gap-x-2 gap-y-1 sm:max-w-full">
        <TextButton onClick={onCancel} tabIndex={0}>
          cancel
        </TextButton>
        <TextButton onClick={onSelectAll} tabIndex={0}>
          select all
        </TextButton>
        <TextButton onClick={download} tabIndex={0}>
          download
        </TextButton>
        <TextButton color="red" onClick={confirmDelete} tabIndex={0}>
          delete
        </TextButton>
      </div>
      {!loading && (
        <FloatingActionButton onClick={confirmDelete}>
          <IconTrash />
          DELETE{ids.size ? ` (${ids.size})?` : '?'}
        </FloatingActionButton>
      )}
      {downloading && (
        <Modal visible>
          <>
            Downloading images
            <div className="flex flex-row w-full mt-4 mb-4 text-sm">
              Processing selected images for download and converting to{' '}
              {AppSettings.get('imageDownloadFormat') || 'JPG'}s. Please wait.
            </div>
            <div className="flex flex-row justify-center w-full">
              <Spinner />
            </div>
          </>
        </Modal>
      )}
    </>
  )
}
