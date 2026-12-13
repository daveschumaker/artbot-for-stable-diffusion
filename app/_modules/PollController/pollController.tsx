'use client'

import { useStore } from 'statery'

import dynamic from 'next/dynamic'
import { useEffectOnce } from 'app/_hooks/useEffectOnce'
import {
  appInfoStore,
  setImageDetailsModalOpen,
  setShowImageReadyToast
} from 'app/_store/appStore'
import {
  decideNewMain,
  enablePingChecker,
  LocalStorageEvents,
  multiStore,
  onLocalStorageEvent
} from 'app/_store/multiStore'
import NiceModal from '@ebay/nice-modal-react'
import { getImageDetails } from 'app/_utils/db'

const Toast = dynamic(() => import('../Toast'))

const PollController = () => {
  const appState = useStore(appInfoStore)
  const multiState = useStore(multiStore)
  const { newImageReady, showImageReadyToast } = appState

  const handleCloseToast = () => {
    // If Toast is closed automatically (or via X), don't
    // clear newImageJobId so we can keep new image indicator
    // in NavBar
    setShowImageReadyToast(false)
  }

  useEffectOnce(() => {
    localStorage[LocalStorageEvents.New] = Date.now()

    const firstCheckDelay = 500
    setTimeout(() => {
      enablePingChecker()
      if (!multiState.otherAvailablePagesFound) {
        decideNewMain()
      }
    }, firstCheckDelay)
    window.addEventListener('storage', onLocalStorageEvent, false)
  })

  return (
    <>
      {newImageReady && (
        <Toast
          // THIS IS FOR DEBUGGING
          disableAutoClose={false}
          handleClose={handleCloseToast}
          handleImageClick={async () => {
            const [{ default: ImageModal }, imageDetails] = await Promise.all([
              import('../ImageModal'),
              getImageDetails(newImageReady)
            ])
            setImageDetailsModalOpen(true)
            NiceModal.show(ImageModal, {
              handleClose: () => NiceModal.remove(ImageModal),
              imageDetails
            })
          }}
          jobId={newImageReady}
          showImageReadyToast={showImageReadyToast}
        />
      )}
    </>
  )
}

export default PollController
