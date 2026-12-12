'use client'

import Head from 'next/head'
import { useQuery } from '@tanstack/react-query'
import { hordePerformanceQuery } from 'app/_api/horde/performance'
import Linker from 'app/_components/Linker'
import PageTitle from 'app/_components/PageTitle'
import Row from 'app/_modules/Row'
import { useLibraryReady } from 'app/_providers/LibraryRecovery'
import SortableTable from 'app/_modules/SortableWorkersTable'

const InfoPage = () => {
  const ready = useLibraryReady()
  const perfStats =
    useQuery({ ...hordePerformanceQuery, enabled: ready }).data ?? null

  let stepsPerRequest: string | number = 'N/A'
  let requestsPerMinute: string | number = 'N/A'

  if (perfStats !== null && perfStats.queued_requests > 0) {
    stepsPerRequest =
      perfStats.queued_megapixelsteps / perfStats.queued_requests
    requestsPerMinute = perfStats.past_minute_megapixelsteps / stepsPerRequest
  }

  return (
    <div>
      <Head>
        <title>General Information - ArtBot</title>
      </Head>
      <Row>
        <div className="inline-block w-1/2">
          <PageTitle>General Information</PageTitle>
        </div>
      </Row>
      <div>
        General information related to resources utilized by the Stable Horde.
      </div>
      {perfStats !== null && (
        <div className="mt-2 text-sm">
          <div className="font-bold">Stable Horde performance</div>
          <div>Queued requests: {perfStats.queued_requests}</div>
          <div>
            Total workers / threads: {perfStats.worker_count}
            {' / '}
            {perfStats.thread_count}
          </div>
          <div>
            Requests fulfilled (1 minute): ~
            {
              // requestsPerMinute is the string 'N/A' until stats arrive.
              typeof requestsPerMinute === 'string' || isNaN(requestsPerMinute)
                ? 'N/A'
                : Math.floor(requestsPerMinute)
            }
          </div>
        </div>
      )}
      <div className="mt-2">
        <ul>
          <li>
            <Linker href="/info/models" passHref>
              Model details
            </Linker>
          </li>
          <Linker href="/info/models?show=favorite-models" passHref>
            Favorite models
          </Linker>
          <li>
            <Linker href="/info/models/updates" passHref>
              Model updates
            </Linker>
          </li>
          <li>
            <Linker href="/info/workers" passHref>
              Worker details
            </Linker>
          </li>
        </ul>
      </div>

      {ready && <SortableTable />}
    </div>
  )
}

export default InfoPage
