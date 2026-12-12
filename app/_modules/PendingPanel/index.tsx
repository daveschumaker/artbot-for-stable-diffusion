'use client'

import dynamic from 'next/dynamic'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { IconPhoto } from '@tabler/icons-react'
import { registerQueueSidebar } from 'app/_controllers/pendingJobsCache'
import { useInputReady } from 'app/_modules/InputProvider/context'
import { useLibraryReady } from 'app/_providers/LibraryRecovery'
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
  const libraryReady = useLibraryReady()
  const inputReady = useInputReady()
  const [ready, setReady] = useState(false)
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
    if (visible && libraryReady) return registerQueueSidebar()
  }, [visible, libraryReady])
  // Commit the prompt first, then mount the sidebar independently of the
  // lower-priority model controls, including on a return visit to Create.
  useEffect(() => {
    if (inputReady) setReady(true)
  }, [inputReady])

  return (
    <div className={styles.PendingPanelWrapper}>
      <FlexRow gap={4} pb={8}>
        <IconPhoto stroke={1.5} /> Image queue
      </FlexRow>
      {libraryReady && ready && visible && <QueueContents />}
    </div>
  )
}
