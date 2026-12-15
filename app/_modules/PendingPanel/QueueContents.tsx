'use client'

import {
  IconFilter,
  IconPhotoOff,
  IconSettings,
  IconSortAscending,
  IconSortDescending
} from '@tabler/icons-react'
import DeferredCard from './DeferredCard'
import {
  compareDoneCards,
  INITIAL_SIDEBAR_CARDS,
  pendingJobsRevision
} from 'app/_controllers/pendingJobsCache'
import styles from './pendingPanel.module.css'
import FlexRow from 'app/_components/FlexRow'
import usePendingJobs, { filterPendingBuckets } from './usePendingJobs'
import { lazy, Suspense, useMemo, useState } from 'react'
import FilterOptions from 'app/_pages/PendingPage/FilterOptions'
import PendingSettings from 'app/_pages/PendingPage/PendingSettings'
import ClearJobs from 'app/_pages/PendingPage/ClearJobs'
import { Button } from 'app/_components/Button'
import PendingPanelImageCard from './PendingPanelImageCard'
import PendingTips from './Tips'

// An empty queue still has filters and tips, but needs no virtual scroller.
const Virtuoso = lazy(async () => ({
  default: (await import('react-virtuoso')).Virtuoso
}))

export default function QueueContents() {
  const [done, processing, queued, waiting, error] = usePendingJobs()
  const [filter, setFilter] = useState('all')
  const [showFilterDropdown, setShowFilterDropdown] = useState(false)
  const [showSettingsDropdown, setShowSettingsDropdown] = useState(false)
  const [sort, setSort] = useState('old')

  const sortedDone = useMemo(
    () =>
      [...done].sort((left, right) =>
        sort === 'old'
          ? compareDoneCards(left, right)
          : compareDoneCards(right, left)
      ),
    [done, sort]
  )
  const buckets = [sortedDone, processing, queued, waiting, error]
  const filteredJobs = filterPendingBuckets(filter, buckets)
  const empty = pendingJobsRevision() > 0 && filteredJobs.length === 0
  const initialCount = Math.min(INITIAL_SIDEBAR_CARDS, filteredJobs.length)
  const renderCard = (index: number) => {
    const card = filteredJobs[index]
    // Virtuoso can still request the previous range as a batch row disappears.
    if (!card) return null
    if (card.deferred) return <DeferredCard key={card.id} id={card.id} />
    return <PendingPanelImageCard key={card.jobId} imageJob={card} />
  }
  return (
    <>
      <FlexRow
        gap={4}
        style={{
          justifyContent: 'space-between',
          position: 'relative',
          width: '100%'
        }}
      >
        {showFilterDropdown && (
          <FilterOptions
            filter={filter}
            setFilter={setFilter}
            jobs={[done, processing, queued, waiting, error]}
            jobCount={buckets.reduce((count, rows) => count + rows.length, 0)}
            setShowFilterDropdown={setShowFilterDropdown}
          />
        )}
        {showSettingsDropdown && (
          <PendingSettings setShowSettingsDropdown={setShowSettingsDropdown} />
        )}
        <FlexRow>
          <ClearJobs filter={'all'} size="small" />
        </FlexRow>
        <FlexRow gap={4} style={{ justifyContent: 'flex-end' }}>
          <Button
            aria-label="Filter image queue"
            onClick={() => setShowFilterDropdown(true)}
            size="square-small"
          >
            <IconFilter stroke={1.5} />
          </Button>
          <Button
            aria-label={
              sort === 'old'
                ? 'Show newest images first'
                : 'Show oldest images first'
            }
            onClick={() => {
              if (sort === 'old') {
                setSort('new')
              } else {
                setSort('old')
              }
            }}
            size="square-small"
          >
            {sort === 'old' && <IconSortDescending stroke={1.5} />}
            {sort === 'new' && <IconSortAscending stroke={1.5} />}
          </Button>
          <Button
            onClick={() => setShowSettingsDropdown(true)}
            size="square-small"
          >
            <IconSettings stroke={1.5} />
          </Button>
        </FlexRow>
      </FlexRow>
      <div className={styles.PendingImagesContainer}>
        {empty && <PendingTips />}
        {empty && (
          <div className={styles.NoRequests}>
            <IconPhotoOff size={36} stroke={1} />
            You have no pending image requests. Why not create something?
          </div>
        )}
        {filteredJobs.length > 0 && (
          <Suspense
            fallback={
              // Show the same leading cards warmed by the queue index.
              <div className="absolute inset-0 overflow-hidden">
                {Array.from({ length: initialCount }, (_, i) => renderCard(i))}
              </div>
            }
          >
            <Virtuoso
              className={styles['virtual-list']}
              totalCount={filteredJobs.length}
              initialItemCount={initialCount}
              style={{ overflowY: 'auto', position: 'absolute', inset: 0 }}
              components={{ Footer: () => <div style={{ height: 16 }} /> }}
              overscan={5}
              itemContent={renderCard}
            />
          </Suspense>
        )}
      </div>
    </>
  )
}
