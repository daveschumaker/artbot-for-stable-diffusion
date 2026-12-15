import { IconAlertTriangleFilled } from '@tabler/icons-react'
import { useStore } from 'statery'
import NiceModal from '@ebay/nice-modal-react'
import dynamic from 'next/dynamic'
import { appInfoStore } from 'app/_store/appStore'

const UserWarningModal = dynamic(() => import('./UserWarningModal'), {
  loading: () => <div role="status">Loading worker preferences…</div>
})

export default function UserWarning() {
  const appState = useStore(appInfoStore)

  if (!appState.useAllowedWorkers && !appState.forceSelectedWorker) {
    return null
  }

  return (
    <>
      <div className="flex-none h-[32px]">
        <button
          aria-label="View worker restrictions"
          className="btn btn-sm btn-ghost normal-case px-[4px]"
          onClick={() => {
            NiceModal.show('lockedToWorker-modal', {
              content: <UserWarningModal />,
              maxWidth: 'max-w-[480px]'
              // title: 'AI Horde Performance'
            })
          }}
        >
          <div style={{ color: 'orange' }}>
            <IconAlertTriangleFilled stroke={1} />
          </div>
        </button>
      </div>
    </>
  )
}
