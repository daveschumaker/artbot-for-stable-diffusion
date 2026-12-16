import type CreateImageRequest from 'app/_data-models/CreateImageRequest'
type FailureReason = 'censored' | 'faulted' | 'download' | 'missing'

export interface BatchFailure {
  id: string
  reason: FailureReason
}

export interface HordeGeneration {
  id: string
  img?: string
  seed?: string
  model?: string
  censored?: boolean
  state?: string
  worker_id?: string
  worker_name?: string
}

export interface HordeStatus {
  done?: boolean
  faulted?: boolean
  kudos?: number
  generations?: HordeGeneration[]
}

interface BatchState {
  batchSubmissionId: string
  batchSize: number
  batchSavedIds: string[]
  batchFailures: BatchFailure[]
  batchKudosAssigned: number
  batchKudosTotal: number
  batchStatusFetchedAt: number
  batchResult: HordeStatus
  batchFirstFailures: Record<string, number>
  batchDownloadRetryDelay: number
  batchDownloadRetryAt: number
  batchCancelStatus: HordeStatus
  batchCancelRequested: boolean
  batchCancelRetryAt: number
  batchCancelRetryDelay: number
  batchFinished: number
  batchProcessing: number
  batchWaiting: number
}

export type PendingBatch = CreateImageRequest &
  Partial<BatchState> & {
    initWaitTime?: number
    requestedAt?: number
    errorMessage?: string
    wait_time?: number
    queue_position?: number
    is_possible?: boolean
  }

// Exhaustive so adding a new field requires defining its cleanup behavior.
export const batchFields = Object.keys({
  batchSubmissionId: true,
  batchSize: true,
  batchSavedIds: true,
  batchFailures: true,
  batchKudosAssigned: true,
  batchKudosTotal: true,
  batchStatusFetchedAt: true,
  batchResult: true,
  batchFirstFailures: true,
  batchDownloadRetryDelay: true,
  batchDownloadRetryAt: true,
  batchCancelStatus: true,
  batchCancelRequested: true,
  batchCancelRetryAt: true,
  batchCancelRetryDelay: true,
  batchFinished: true,
  batchProcessing: true,
  batchWaiting: true
} satisfies Record<keyof BatchState, true>)

export const savedIds = (job: PendingBatch): string[] =>
  Array.isArray(job.batchSavedIds) ? [...job.batchSavedIds] : []

export const failures = (job: PendingBatch): BatchFailure[] =>
  Array.isArray(job.batchFailures) ? [...job.batchFailures] : []

export const isUnusable = (gen: HordeGeneration) =>
  gen.censored === true || (gen.state !== undefined && gen.state !== 'ok')

export const failureReason = (gen: HordeGeneration): FailureReason =>
  gen.censored || gen.state === 'censored' || gen.state === 'csam'
    ? 'censored'
    : 'faulted'

export const describeFailures = (list: BatchFailure[]) => {
  const counts: Record<FailureReason, number> = {
    censored: 0,
    faulted: 0,
    download: 0,
    missing: 0
  }
  list.forEach(({ reason }) => counts[reason]++)
  const parts = []
  if (counts.censored) parts.push(`${counts.censored} censored by the worker`)
  if (counts.faulted) parts.push(`${counts.faulted} failed on the worker`)
  if (counts.download) parts.push(`${counts.download} failed to download`)
  if (counts.missing) parts.push(`${counts.missing} not returned by AI Horde`)
  return parts.join(', ')
}

// A later status may omit previously delivered generations or refresh a URL.
// Preserve the original order and the highest running total for this request.
export function mergeResult(
  job: PendingBatch,
  status: HordeStatus
): HordeStatus {
  const generations = new Map<string, HordeGeneration>()
  for (const list of [job.batchResult?.generations, status.generations]) {
    if (!Array.isArray(list)) continue
    for (const gen of list) {
      if (!gen?.id) continue
      const previous = generations.get(gen.id)
      generations.set(gen.id, {
        ...previous,
        ...gen,
        img: gen.img || previous?.img
      })
    }
  }
  return {
    done: status.done || job.batchResult?.done,
    faulted: status.faulted || job.batchResult?.faulted,
    kudos: Math.max(job.batchKudosTotal || 0, Number(status.kudos) || 0),
    generations: [...generations.values()]
  }
}

export function imageShare(
  job: PendingBatch,
  total: number,
  recovered: { kudos?: number }[],
  incoming: number
) {
  const assigned = recovered.reduce(
    (sum, row) => sum + (Number(row.kudos) || 0),
    job.batchKudosAssigned || 0
  )
  return incoming ? Math.max(0, total - assigned) / incoming : 0
}
