'use client'

import dynamic from 'next/dynamic'
import { useSyncExternalStore } from 'react'
import { IconPhoto } from '@tabler/icons-react'
import { useBackgroundReady } from 'app/_providers/DraftStartup'
import FlexRow from 'app/_components/FlexRow'
import styles from './pendingPanel.module.css'

const QueueContents = dynamic(() => import('./QueueContents'))

// Keep in sync with the sidebar breakpoint in pendingPanel.module.css.
const desktop = () => window.matchMedia('(min-width: 756px)')
function subscribe(update: () => void) {
  const query = desktop()
  query.addEventListener('change', update)
  return () => query.removeEventListener('change', update)
}

export default function PendingPanel() {
  const ready = useBackgroundReady()
  const visible = useSyncExternalStore(
    subscribe,
    () => desktop().matches,
    () => false
  )
  return (
    <div className={styles.PendingPanelWrapper}>
      <FlexRow gap={4} pb={8}>
        <IconPhoto stroke={1.5} /> Image queue
      </FlexRow>
      {ready && visible && <QueueContents />}
    </div>
  )
}
