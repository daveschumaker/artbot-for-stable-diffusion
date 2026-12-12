import AppSettings from 'app/_data-models/AppSettings'
import CreateImageRequest from 'app/_data-models/CreateImageRequest'
import type DefaultPromptInput from 'app/_data-models/DefaultPromptInput'
import ImageParamsForApi, {
  IArtBotImageDetails
} from 'app/_data-models/ImageParamsForApi'
import { clientHeader, getApiHostServer } from 'app/_utils/appUtils'
import { requestedImageCount } from 'app/_utils/batchRequests'
import { planPendingJobs } from 'app/_utils/pendingUtils'
import { expandSubmission, submissionModels } from 'app/_utils/submissionPlan'

// Keep estimates separate from the real submission lock. Reuse one quote for
// requests differing only in prompt text or seed. Never enqueue or save rows.
export async function quoteSubmission(
  input: DefaultPromptInput,
  signal: AbortSignal
) {
  const base = new CreateImageRequest({
    ...input,
    models: submissionModels(input)
  })
  const variants = expandSubmission(base)
  const groups = new Map<string, { row: CreateImageRequest; copies: number }>()
  let images = 0
  for (const variant of variants.length ? variants : [base]) {
    if (signal.aborted) throw new Error('Estimate cancelled')
    for (const row of await planPendingJobs(variant)) {
      const n = requestedImageCount(row)
      images += n
      const key = JSON.stringify([
        row.models,
        row.width,
        row.height,
        row.steps,
        row.sampler,
        row.clipskip,
        row.cfg_scale,
        row.denoising_strength,
        n
      ])
      const group = groups.get(key)
      if (group) group.copies++
      else groups.set(key, { row, copies: 1 })
      if (groups.size > 10)
        return {
          error:
            'More than 10 distinct request types. Use the local estimate or reduce the combinations.'
        }
    }
  }
  let total = 0
  for (const { row, copies } of groups.values()) {
    if (signal.aborted) throw new Error('Estimate cancelled')
    const params = new ImageParamsForApi(row as unknown as IArtBotImageDetails)
    const response = await fetch(
      `${getApiHostServer()}/api/v2/generate/async`,
      {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'Client-Agent': clientHeader(),
          apikey: AppSettings.get('apiKey')?.trim() || '0000000000'
        },
        body: JSON.stringify({ ...params, dry_run: true })
      }
    )
    if (!response.ok) throw new Error('Horde estimate unavailable')
    const { kudos } = await response.json()
    if (typeof kudos !== 'number' || !Number.isFinite(kudos) || kudos < 0)
      throw new Error('Horde did not return a cost')
    total += kudos * copies
  }
  return { images, total }
}
