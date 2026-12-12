'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'

import { useEffectOnce } from 'app/_hooks/useEffectOnce'
import AppSettings from 'app/_data-models/AppSettings'
import { JobStatus } from '_types'
import CreateImageRequest from 'app/_data-models/CreateImageRequest'
import { deleteDoneFromPending } from 'app/_utils/db'
import { db } from 'app/_db/dexie'

import Linker from 'app/_components/Linker'
import PageTitle from 'app/_components/PageTitle'
import styles from './pendingPage.module.css'
import {
  deletePendingJob,
  deletePendingJobs
} from 'app/_controllers/pendingJobsCache'
import FlexRow from 'app/_components/FlexRow'
import { IconFilter, IconInfoTriangle, IconSettings } from '@tabler/icons-react'
import { Button } from 'app/_components/Button'
import FilterOptions from './FilterOptions'
import usePendingJobs, {
  filterPendingBuckets
} from 'app/_modules/PendingPanel/usePendingJobs'
import Accordion from 'app/_components/Accordion'
import AccordionItem from 'app/_components/AccordionItem'
import MaxWidth from 'app/_components/MaxWidth'
import PendingSettings from './PendingSettings'
import ClearJobs from './ClearJobs'
import clsx from 'clsx'
import VirtualListContainer from './VirtualListContainer'

const PendingPage = () => {
  const [filter, setFilter] = useState('all')
  const [validatePending, setValidatePending] = useState(false)

  const [showFilterDropdown, setShowFilterDropdown] = useState(false)
  const [showSettingsDropdown, setShowSettingsDropdown] = useState(false)

  const buckets = usePendingJobs()
  const [done, processing, queued, waiting, error] = buckets
  const count = buckets.reduce((total, group) => total + group.length, 0)
  const sorted = useMemo(
    () =>
      [...filterPendingBuckets(filter, buckets)].sort((a, b) => a.id - b.id),
    [filter, buckets]
  )

  const jobsInProgress = processing.length + queued.length

  useEffectOnce(() => {
    return () => {
      if (AppSettings.get('autoClearPending')) {
        deletePendingJobs(JobStatus.Done)
        deleteDoneFromPending()
      }
    }
  })

  /**
   * Handle a potential race condition where images are somehow deleted from completed items table
   * but never removed from pending items table, resulting in all sorts of errors.
   */
  const verifyImagesExist = useCallback(async () => {
    if (typeof window !== 'undefined' && window.DEBUG_PENDING_JOBS) {
      console.log(`pendingPage#verifyImagesExist`)
    }

    // The first render has no cache snapshot yet. Only remove cards for
    // which the gallery index confirms the corresponding image is gone.
    if (!done.length) return
    const ids = done.map((card: CreateImageRequest) => card.jobId)
    const existing = new Set(
      await db.completed.where('jobId').anyOf(ids).keys()
    )
    for (const id of ids) {
      if (!existing.has(id)) await deletePendingJob(id)
    }

    setValidatePending(true)
  }, [done])

  useEffect(() => {
    if (!validatePending) {
      verifyImagesExist()
    }
  }, [validatePending, verifyImagesExist])

  let titleDescript = `All images (${count})`

  if (filter === 'processing') {
    titleDescript = `Processing (${jobsInProgress})`
  }

  if (filter === 'done') {
    titleDescript = `Finished (${done.length})`
  }

  if (filter === 'waiting') {
    titleDescript = `Waiting (${waiting.length})`
  }

  if (filter === 'error') {
    titleDescript = `Errors (${error.length})`
  }

  return (
    <div style={{ overflowAnchor: 'none' }}>
      <div
        className="flex flex-row items-center w-full"
        style={{
          justifyContent: 'space-between',
          paddingBottom: '8px',
          position: 'relative'
        }}
      >
        <div style={{ width: '100%' }}>
          <PageTitle style={{ marginBottom: 0 }}>
            Image queue: {titleDescript}
          </PageTitle>
        </div>
      </div>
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
            jobs={buckets}
            jobCount={count}
            setShowFilterDropdown={setShowFilterDropdown}
          />
        )}
        {showSettingsDropdown && (
          <PendingSettings setShowSettingsDropdown={setShowSettingsDropdown} />
        )}
        <FlexRow>
          <ClearJobs filter={filter} />
        </FlexRow>
        <FlexRow gap={4} style={{ justifyContent: 'flex-end' }}>
          <Button onClick={() => setShowFilterDropdown(true)}>
            <IconFilter stroke={1.5} />
          </Button>
          <Button onClick={() => setShowSettingsDropdown(true)}>
            <IconSettings stroke={1.5} />
          </Button>
        </FlexRow>
      </FlexRow>
      {AppSettings.get('useWorkerId') && (
        <div style={{ paddingTop: '12px' }}>
          <Accordion>
            <AccordionItem
              title={
                <FlexRow gap={4}>
                  <IconInfoTriangle />
                  <strong>Using single worker</strong>
                </FlexRow>
              }
            >
              <div
                className="text-amber-400 font-semibold rounded border border-amber-400"
                style={{
                  border: '1px solid rgb(251 191 36)',
                  fontSize: '14px',
                  fontWeight: 700,
                  margin: '8px 0',
                  padding: '8px'
                }}
              >
                FYI: You are currently sending jobs to only one worker. Jobs may
                not complete if worker is not available or under heavy load, or
                certain request parameters aren&apos;t available (i.e., model,
                image resolution, post-processors).
              </div>
            </AccordionItem>
          </Accordion>
        </div>
      )}
      <MaxWidth
        style={{
          display: 'flex',
          flexDirection: 'column',
          flexGrow: 1,
          position: 'relative'
        }}
      >
        <VirtualListContainer
          completedJobs={done}
          items={sorted}
          jobsInProgress={jobsInProgress + waiting.length > 0}
        />

        {(count === 0 || sorted.length === 0) && (
          <div
            className={clsx(
              styles.ListWrapper,
              count > 0 && styles.ListWrapperHasItems
            )}
          >
            {count === 0 && (
              <div style={{ padding: '16px 16px 12px 0' }}>
                No images pending.{' '}
                <Linker href="/" style={{ color: 'rgb(34 211 238)' }}>
                  Why not create something?
                </Linker>
              </div>
            )}
          </div>
        )}
      </MaxWidth>
    </div>
  )
}

export default PendingPage
