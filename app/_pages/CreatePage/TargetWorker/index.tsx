import { useLibraryReady } from 'app/_providers/LibraryRecovery'
import { useModal } from '@ebay/nice-modal-react'
import { IconDevicesPc } from '@tabler/icons-react'
import { Button } from 'app/_components/Button'
import Modal from 'app/_componentsV2/Modal'
import dynamic from 'next/dynamic'
import { useEffect } from 'react'
import { setForceSelectedWorker } from 'app/_store/appStore'

const SelectTargetWorker = dynamic(() => import('./SelectTargetWorker'), {
  loading: () => <div role="status">Loading worker picker…</div>
})

export default function TargetWorker() {
  const targetWorkerModal = useModal(Modal)
  const ready = useLibraryReady()
  useEffect(() => {
    if (!ready) return
    const worker = sessionStorage.getItem('forceSelectedWorker')

    if (worker) {
      setForceSelectedWorker(true)
    }
  }, [ready])

  return (
    <>
      <div style={{ paddingTop: '8px', position: 'relative' }}>
        <Button
          aria-label="Target specific worker"
          onClick={() => {
            targetWorkerModal.show({
              buttons: (
                <div className="flex flex-row justify-end gap-4">
                  <button
                    className="btn"
                    onClick={() => {
                      targetWorkerModal.remove()
                    }}
                  >
                    Close
                  </button>
                </div>
              ),
              content: <SelectTargetWorker />,
              id: 'worker-target-modal',
              // handleClose: fetchAllWorkersDetails,
              maxWidth: 'max-w-[480px]',
              title: 'Target Specific Worker'
            })
          }}
          size="square-small"
        >
          <IconDevicesPc stroke={1.5} />
        </Button>
      </div>
    </>
  )
}
