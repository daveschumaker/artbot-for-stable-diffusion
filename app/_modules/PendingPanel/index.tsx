'use client'

import dynamic from 'next/dynamic'
import { useEffect, useSyncExternalStore } from 'react'
import { IconPhoto } from '@tabler/icons-react'
import { primeDoneCards } from 'app/_controllers/pendingJobsCache'
import { useBackgroundReady } from 'app/_providers/DraftStartup'
import FlexRow from 'app/_components/FlexRow'
import styles from './pendingPanel.module.css'

const loadQueue = () => import('./QueueContents')
const QueueContents = dynamic(loadQueue)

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
  // Start fetching desktop code while the draft loads. Read the leading
  // cards in parallel with mounting Virtuoso, without blocking the prompt.
  useEffect(() => {
    if (visible) void loadQueue().catch(() => {})
  }, [visible])
  useEffect(() => {
    if (visible && ready) primeDoneCards()
  }, [visible, ready])

  return (
    <div className={styles.PendingPanelWrapper}>
      <FlexRow gap={4} pb={8}>
        <IconPhoto stroke={1.5} /> Image queue
      </FlexRow>
      {ready && visible && <QueueContents />}
    </div>
  )
}
