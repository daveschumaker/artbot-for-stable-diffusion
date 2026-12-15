import { JobStatus } from '_types'
import { fetchImageFromUrl } from 'app/_api/getFinishedImage'
import {
  setPendingJob,
  updatePendingJobProperties
} from 'app/_controllers/pendingJobsCache'
import { generateBase64Thumbnail } from './imageUtils'
import { promptMetadataText, withPromptMetadata } from './promptMetadata'
import { saveBatchImageAndCard } from 'app/_db/batchTransactions'
import { getImageDetails } from 'app/_db/completedImages'
import { updatePendingJobInDexie } from 'app/_db/pendingJobs'
import {
  batchFields,
  type PendingBatch,
  type HordeGeneration,
  type BatchFailure
} from './batchState'

const IMAGE_DOWNLOAD_RETRY_MS = 120000
const REQUEST_ONLY_FIELDS = [
  'id',
  ...batchFields,
  'errorMessage',
  'errorStatus',
  'requestedAt',
  'queue_position',
  'wait_time',
  'initWaitTime',
  'is_possible'
]

/** Saves one finished image. Resolves to its completed row, or throws. */
const saveImage = async ({
  job,
  gen,
  base64String,
  batchIndex,
  kudos
}: {
  job: PendingBatch
  gen: HordeGeneration
  base64String: string
  batchIndex: number
  kudos: number
}) => {
  const seed = String(gen.seed ?? '')
  const stamped = await withPromptMetadata(
    base64String,
    promptMetadataText(job, seed)
  )
  const image = stamped || base64String
  const thumbnail = await generateBase64Thumbnail(image, gen.id)

  const request: Record<string, any> = { ...job }
  REQUEST_ONLY_FIELDS.forEach((field) => delete request[field])

  const row = {
    ...request,
    jobId: gen.id,
    hordeImageId: gen.id,
    hordeRequestId: job.jobId,
    batchIndex,
    base64String: image,
    thumbnail,
    seed,
    model: gen.model,
    worker_id: gen.worker_id,
    worker_name: gen.worker_name,
    censored: false,
    canRate: false,
    kudos,
    done: true,
    jobStatus: JobStatus.Done,
    timestamp: Date.now()
  }

  const card = await saveBatchImageAndCard(job, row)
  getImageDetails.delete(gen.id)
  setPendingJob(card)
  return card
}

// Three lanes per tab, shared by every batch. Keep the permit through the
// serialized save so slow thumbnail creation never queues up decoded images.
const capacity = 3
let available = capacity
const waiting: (() => void)[] = []
let saveTail = Promise.resolve()

async function withDownloadSlot(run: () => Promise<void>) {
  if (available) available--
  else await new Promise<void>((resolve) => waiting.push(resolve))
  try {
    await run()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else available++
  }
}

export async function downloadBatch(
  job: PendingBatch,
  items: { gen: HordeGeneration; index: number }[],
  kudos: number,
  cancelled: boolean,
  saved: Set<string>
) {
  const firstFailures = { ...job.batchFirstFailures }
  const failed: BatchFailure[] = []
  const added: string[] = []
  let retrying = false
  let stopped = false

  // Take the next image when a slot frees up. A slow URL cannot hold up
  // every third image or reserve all future slots ahead of another batch.
  let cursor = 0
  const worker = async () => {
    while (!stopped && cursor < items.length) {
      const { gen, index } = items[cursor++]
      await withDownloadSlot(async () => {
        if (stopped) return
        const base64String = gen.img
          ? await fetchImageFromUrl(gen.img, 30000)
          : false
        const commit = saveTail.then(async () => {
          if (stopped) return
          if (base64String) {
            await saveImage({
              job,
              gen,
              base64String,
              batchIndex: index,
              kudos
            })
            delete firstFailures[gen.id]
            added.push(gen.id)
            saved.add(gen.id)
            updatePendingJobProperties(job.jobId, { batchSavedIds: [...saved] })
            return
          }
          if (cancelled) {
            retrying = true
            return
          }
          if (!Object.hasOwn(firstFailures, gen.id)) {
            firstFailures[gen.id] = Date.now()
            await updatePendingJobInDexie(job.id, {
              batchFirstFailures: { ...firstFailures }
            })
          }
          if (Date.now() - firstFailures[gen.id] < IMAGE_DOWNLOAD_RETRY_MS) {
            retrying = true
          } else {
            failed.push({ id: gen.id, reason: 'download' })
            delete firstFailures[gen.id]
          }
        })
        saveTail = commit.catch(() => {
          stopped = true
        })
        await commit
      })
    }
  }
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(capacity, items.length) }, worker)
  )
  const error = results.find((result) => result.status === 'rejected')
  if (error) throw error.reason
  return { added, failed, retrying, firstFailures }
}
