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
import { useMemo, useState } from 'react'
import FilterOptions from 'app/_pages/PendingPage/FilterOptions'
import PendingSettings from 'app/_pages/PendingPage/PendingSettings'
import ClearJobs from 'app/_pages/PendingPage/ClearJobs'
import { Button } from 'app/_components/Button'
import { Virtuoso } from 'react-virtuoso'
import PendingPanelImageCard from './PendingPanelImageCard'
import PendingTips from './Tips'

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
      <div className={styles.PendingImagesContainer} style={{}}>
        {empty && <PendingTips />}
        {empty && (
          <div className={styles.NoRequests}>
            <IconPhotoOff size={36} stroke={1} />
            You have no pending image requests. Why not create something?
          </div>
        )}
        {filteredJobs.length > 0 && (
          <Virtuoso
            className={styles['virtual-list']}
            totalCount={filteredJobs.length}
            initialItemCount={Math.min(
              INITIAL_SIDEBAR_CARDS,
              filteredJobs.length
            )}
            style={{
              overflowY: 'auto',
              position: 'absolute',
              marginTop: '0',
              top: '0',
              bottom: '0',
              left: '0',
              right: '0'
            }}
            components={{
              Footer: () => {
                return (
                  <div
                    style={{
                      height: '8px',
                      marginBottom: '8px'
                    }}
                  >
                    {' '}
                  </div>
                )
              }
            }}
            overscan={5}
            itemContent={(index) => {
              const card = filteredJobs[index]
              if (card.deferred)
                return <DeferredCard key={card.id} id={card.id} />
              return <PendingPanelImageCard key={card.jobId} imageJob={card} />
            }}
          />
        )}
      </div>
    </>
  )
}
