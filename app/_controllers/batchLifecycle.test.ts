/**
 * @jest-environment ./test-utils/jsdomWithIndexedDb.js
 *
 * Batched requests (params.n > 1) through the real queue, polling and
 * IndexedDB code, against a fake AI Horde that tracks each request's images.
 * See jobLifecycle.test.ts for single-image requests.
 */
import 'fake-indexeddb/auto'
import { JobStatus } from '_types'

const mockImages = { validUrls: null as null | Set<string> }

jest.mock('app/_utils/analytics', () => ({
  trackNewSession: jest.fn(async () => {})
}))

jest.mock('app/_api/telemetry', () => ({
  trackEvent: jest.fn(),
  trackGaEvent: jest.fn()
}))

jest.mock('app/_utils/primaryWindow', () => ({
  onPrimaryTakeover: () => () => {},
  pageHasFocus: () => true,
  pageIsPrimaryWindow: () => true,
  pageIsVisible: () => true
}))

jest.mock('app/_utils/blobUtils', () => ({
  initBlob: jest.fn(),
  blobToBase64: async () => 'data:image/webp;base64,STAMPED'
}))

const response = (status: number, body: any = {}) => ({
  status,
  ok: status < 400,
  json: async () => body,
  blob: async () => 'raw-blob',
  headers: { get: () => null }
})

interface FakeGeneration {
  id: string
  img: string
  seed: string
  model: string
  censored: boolean
  state: string
  worker_id: string
  worker_name: string
}

interface FakeRequest {
  id: string
  n: number
  body: any
  generations: FakeGeneration[]
  faulted: boolean
  cancelled: boolean
  gone: boolean
}

const createFakeHorde = () => {
  const horde = {
    requests: new Map<string, FakeRequest>(),
    submissions: [] as any[],
    statusCalls: 0,
    deletes: [] as string[],
    finish(id: string, count: number, overrides: Partial<FakeGeneration> = {}) {
      const request = horde.requests.get(id)!
      for (let i = 0; i < count; i++) {
        const index = request.generations.length
        if (index >= request.n) break
        request.generations.push({
          id: `${id}-img-${index}`,
          img: `https://r2.example.com/${id}-${index}.webp`,
          seed: String(1000 + index),
          model: 'Deliberate',
          censored: false,
          state: 'ok',
          worker_id: 'worker-id',
          worker_name: 'worker-name',
          ...overrides
        })
      }
    },
    finishAll(id: string) {
      const request = horde.requests.get(id)!
      horde.finish(id, request.n - request.generations.length)
    },
    statusBody(request: FakeRequest) {
      const finished = request.generations.length
      const done = request.cancelled || request.faulted || finished >= request.n
      return {
        done,
        faulted: request.faulted,
        finished,
        processing: done ? 0 : 1,
        waiting: done ? 0 : Math.max(0, request.n - finished - 1),
        restarted: 0,
        wait_time: done ? 0 : 20,
        queue_position: 0,
        is_possible: true,
        // Like the real Horde: the running total for images finished so far.
        kudos: 10 * finished,
        generations: request.generations
      }
    },
    fetch: jest.fn(async (url: string, options: any = {}): Promise<any> => {
      if (url.endsWith('/api/v2/generate/async')) {
        const body = JSON.parse(options.body)
        horde.submissions.push(body)
        const id = `horde-${horde.submissions.length}`
        horde.requests.set(id, {
          id,
          n: body.params.n,
          body,
          generations: [],
          faulted: false,
          cancelled: false,
          gone: false
        })
        return response(202, { id, kudos: 10 * body.params.n })
      }

      const match = url.match(/\/api\/v2\/generate\/(check|status)\/(.+)$/)
      if (match) {
        const [, kind, id] = match
        const request = horde.requests.get(id)
        if (!request || request.gone) return response(404, {})
        const body: any = horde.statusBody(request)
        if (kind === 'check') {
          delete body.generations
          return response(200, body)
        }
        if (options.method === 'DELETE') {
          horde.deletes.push(id)
          request.cancelled = true
          return response(200, horde.statusBody(request))
        }
        horde.statusCalls++
        return response(200, body)
      }

      // R2 image downloads.
      return response(200)
    })
  }
  return horde
}

const stubBrowserImageHelpers = () => {
  const imageUtils = require('app/_utils/imageUtils')
  const helperUtils = require('app/_utils/helperUtils')
  const finishedImage = require('app/_api/getFinishedImage')

  jest.spyOn(imageUtils, 'base64toBlob').mockImplementation(async () => ({
    addOrUpdateExifData: async () => 'stamped-blob'
  }))
  jest
    .spyOn(imageUtils, 'generateBase64Thumbnail')
    .mockImplementation(async () => 'THUMBNAIL')
  jest
    .spyOn(imageUtils, 'isBase64UrlImage')
    .mockImplementation(async () => true)
  jest
    .spyOn(helperUtils, 'blobToBase64')
    .mockImplementation(async () => 'data:image/webp;base64,RAW')
  jest
    .spyOn(finishedImage, 'fetchImageFromUrl')
    .mockImplementation(async (url: any) =>
      mockImages.validUrls && !mockImages.validUrls.has(url) ? false : 'RAW'
    )
}

const load = () => ({
  CreateImageRequest: require('app/_data-models/CreateImageRequest').default,
  AppSettings: require('app/_data-models/AppSettings').default,
  appStore: require('app/_store/appStore'),
  cache: require('app/_controllers/pendingJobsCache'),
  controller: require('app/_controllers/pendingJobsController'),
  database: require('app/_utils/db'),
  clearPendingJobs: require('app/_controllers/clearPendingJobs')
    .clearPendingJobs,
  batches: require('app/_db/batchTransactions'),
  dexie: require('app/_db/dexie').db,
  imageCache: require('app/_utils/imageCache'),
  batchJobs: require('app/_utils/batchJobs'),
  pendingUtils: require('app/_utils/pendingUtils'),
  createImageJob: require('app/_utils/V2/createImageJob').createImageJob
})

const waitFor = async (assertion: () => Promise<void> | void) => {
  const deadline = Date.now() + 2000
  let lastError: unknown
  while (Date.now() < deadline) {
    try {
      return await assertion()
    } catch (err) {
      lastError = err
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  throw lastError
}

describe('batched image requests', () => {
  let app: ReturnType<typeof load>
  let horde: ReturnType<typeof createFakeHorde>
  let clockOffset = 0
  const realNow = Date.now.bind(Date)

  // Polls are throttled to respect the Horde's status rate limit.
  const advance = (ms: number) => {
    clockOffset += ms
  }

  const request = (overrides = {}) =>
    new app.CreateImageRequest({
      prompt: 'a cat in a hat',
      models: ['Deliberate'],
      numImages: 1,
      sampler: 'k_euler',
      steps: 20,
      cfg_scale: 7,
      width: 512,
      height: 512,
      ...overrides
    })

  const allCached = () => app.cache.getAllPendingJobs() as any[]

  const queue = async (overrides = {}) => {
    await app.pendingUtils.createPendingJob(request(overrides))
  }

  const submitAll = async () => {
    for (let pass = 0; pass < 20; pass++) {
      if (allCached().every((job) => job.jobStatus !== JobStatus.Waiting)) {
        break
      }
      await app.controller.createImageJobs()
    }
  }

  const poll = async (jobId = 'horde-1') => {
    advance(20000)
    const job = app.cache.getPendingJob(jobId)
    return app.imageCache.checkCurrentJob(job)
  }

  const savedImages = async () =>
    (await app.database._allCompletedJobs()).sort((a: any, b: any) =>
      a.jobId.localeCompare(b.jobId)
    )

  beforeEach(async () => {
    jest.resetModules()
    localStorage.clear()
    mockImages.validUrls = null
    clockOffset = 0
    jest.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset)

    horde = createFakeHorde()
    global.fetch = horde.fetch as any

    app = load()
    stubBrowserImageHelpers()
    await Promise.all(app.dexie.tables.map((table: any) => table.clear()))
    app.cache.resetPendingCache()
  })

  afterEach(() => {
    app.dexie.close()
    jest.restoreAllMocks()
  })

  describe('planning requests', () => {
    it.each([false, true])(
      'matches the sampler estimate with steps enabled=%s',
      async (useMultiSteps) => {
        const options = {
          models: ['Deliberate'],
          numImages: 4,
          useMultiSamplers: true,
          multiSamplers: ['k_euler', 'k_heun'],
          useMultiSteps,
          multiSteps: '10,20'
        }
        const { summarizeSubmission } = require('app/_utils/submissionPlan')
        const expected = useMultiSteps ? [4, 4, 4, 4] : [4, 4]
        expect(summarizeSubmission(options).images).toBe(expected.length * 4)
        await app.createImageJob(request(options))
        await submitAll()
        expect(horde.submissions.map((body) => body.params.n)).toEqual(expected)
      }
    )

    it('quotes actual chunk sizes across steps without enqueueing or counting costs twice', async () => {
      const { quoteSubmission } = require('app/_api/quoteSubmission')
      const { estimateSubmission } = require('app/_utils/submissionPlan')
      const DefaultInput =
        require('app/_data-models/DefaultPromptInput').default
      const input = new DefaultInput({
        prompt: '{red|green} fox',
        models: ['Deliberate'],
        numImages: 45,
        useMultiSteps: true,
        multiSteps: '10,20'
      })
      const calls: number[][] = []
      horde.fetch.mockImplementation(async (_url, options) => {
        const { dry_run, params } = JSON.parse(options.body)
        expect(dry_run).toBe(true)
        calls.push([params.n, params.steps])
        return response(200, { kudos: params.steps * params.n + 1 })
      })
      const signal = new AbortController().signal
      await expect(quoteSubmission(input, signal)).resolves.toEqual({
        images: 180,
        total: 2712
      })
      expect(calls).toEqual([
        [20, 10],
        [5, 10],
        [20, 20],
        [5, 20]
      ])
      expect(await app.dexie.pending.count()).toBe(0)
      const batched = estimateSubmission(input)
      app.AppSettings.set('batchImageRequests', false)
      expect(estimateSubmission(input) - batched).toBe(180 - 12)
      calls.length = 0
      await expect(quoteSubmission(input, signal)).resolves.toEqual({
        images: 180,
        total: 2880
      })
      expect(calls).toEqual([
        [1, 10],
        [1, 20]
      ])
    })

    it('does not start a large quote fan-out or return partial prices', async () => {
      const { quoteSubmission } = require('app/_api/quoteSubmission')
      const DefaultInput =
        require('app/_data-models/DefaultPromptInput').default
      const input = new DefaultInput({
        prompt: 'test',
        useMultiSteps: true,
        multiSteps: '1,2,3,4,5,6,7,8,9,10,11'
      })
      const signal = new AbortController().signal
      expect((await quoteSubmission(input, signal)).error).toMatch(
        /10 distinct/
      )
      expect(horde.fetch).not.toHaveBeenCalled()
      horde.fetch
        .mockResolvedValueOnce(response(200, { kudos: 3 }))
        .mockResolvedValueOnce(response(429))
      await expect(
        quoteSubmission({ ...input, multiSteps: '10,20' }, signal)
      ).rejects.toThrow()
      expect(await app.dexie.pending.count()).toBe(0)
    })

    it('previews chunk sizes and explains random selections', () => {
      const { summarizeSubmission } = require('app/_utils/submissionPlan')
      const input = { numImages: 45, models: ['Deliberate'] }
      expect(summarizeSubmission(input).description).toBe(
        '45 images · 3 Horde requests (20 + 20 + 5)'
      )
      expect(
        summarizeSubmission({ ...input, sampler: 'random' }).description
      ).toContain(
        '45 Horde requests. One request per image for random samplers'
      )
    })

    it('queues one request for several images of the same prompt', async () => {
      await queue({ numImages: 3 })

      expect(allCached()).toHaveLength(1)
      expect(allCached()[0]).toMatchObject({
        batchSize: 3,
        numImages: 3,
        jobStatus: JobStatus.Waiting
      })
    })

    it('sends four images as one request by default', async () => {
      await queue({ numImages: 4 })
      await submitAll()

      expect(horde.submissions).toHaveLength(1)
      expect(horde.submissions[0].params.n).toBe(4)
      // A fixed seed stays as it is; the Horde gives every image that seed,
      // just as separate requests did.
      expect(horde.submissions[0].params.seed_variation).toBeUndefined()
    })

    it.each([
      [1, [1]],
      [20, [20]],
      [21, [20, 1]],
      [45, [20, 20, 5]],
      [200, Array(10).fill(20)]
    ])('splits %i images into requests of %j', async (numImages, sizes) => {
      await queue({ numImages })

      expect(allCached().map((job) => job.batchSize)).toEqual(sizes)
    })

    it('caps a submission at 200 images', async () => {
      const params = request()
      params.numImages = 500
      await app.pendingUtils.createPendingJob(params)

      const sizes = (await app.dexie.pending.toArray()).map(
        (job: any) => job.batchSize
      )
      expect(sizes.reduce((sum: number, n: number) => sum + n, 0)).toBe(200)
    })

    it.each([
      ['a random sampler', { sampler: 'random' }],
      ['a random orientation', { orientationType: 'random' }],
      ['a random model', { models: ['random'] }],
      ['any model', { models: [''] }]
    ])('uses one request per image with %s', async (_name, overrides) => {
      jest
        .spyOn(app.CreateImageRequest, 'getRandomModel')
        .mockReturnValue('Deliberate')
      await queue({ numImages: 3, ...overrides })

      expect(allCached()).toHaveLength(3)
      expect(allCached().every((job) => job.batchSize === undefined)).toBe(true)
    })

    it('submits the independently selected model and sampler for each image', async () => {
      jest
        .spyOn(app.CreateImageRequest, 'getRandomModel')
        .mockReturnValueOnce('Model A')
        .mockReturnValueOnce('Model B')
      jest
        .spyOn(app.CreateImageRequest, 'getRandomSampler')
        .mockReturnValueOnce('k_euler')
        .mockReturnValueOnce('k_heun')
      await queue({ numImages: 2, models: ['random'], sampler: 'random' })
      await submitAll()
      expect(
        horde.submissions.map(({ models, params }) => [
          models,
          params.sampler_name,
          params.n
        ])
      ).toEqual([
        [['Model A'], 'k_euler', 1],
        [['Model B'], 'k_heun', 1]
      ])
    })

    it('uses one request per image when batching is off', async () => {
      app.AppSettings.set('batchImageRequests', false)
      await queue({ numImages: 3 })
      await submitAll()

      expect(allCached().every((job) => job.batchSize === undefined)).toBe(true)
      expect(horde.submissions.map((body) => body.params.n)).toEqual([1, 1, 1])
    })

    it('batches each model of a multi-model request separately', async () => {
      await queue({ models: ['Deliberate', 'Anything'], numImages: 2 })

      expect(
        allCached()
          .map((job) => [job.models[0], job.batchSize])
          .sort()
      ).toEqual([
        ['Anything', 2],
        ['Deliberate', 2]
      ])
    })

    it('batches each permutation of a multi-steps request', async () => {
      await app.createImageJob(
        request({ numImages: 3, useMultiSteps: true, multiSteps: '10,20' })
      )

      expect(
        allCached()
          .map((job) => [job.steps, job.batchSize])
          .sort()
      ).toEqual([
        [10, 3],
        [20, 3]
      ])
    })

    // Every row from before this feature stores the whole submission size in
    // numImages. Sending that as n would multiply the images requested.
    it('sends n = 1 for rows without a batch size, whatever numImages says', async () => {
      await app.dexie.pending.add({
        ...request({ numImages: 10 }),
        jobId: 'legacy-row',
        jobStatus: JobStatus.Waiting
      })
      await app.cache.initLoadPendingJobsFromDb()
      await submitAll()

      expect(horde.submissions).toHaveLength(1)
      expect(horde.submissions[0].params.n).toBe(1)
    })

    it('never sends more than 20 images in one request', async () => {
      await app.dexie.pending.add({
        ...request({ numImages: 50 }),
        batchSize: 50,
        jobId: 'oversized',
        jobStatus: JobStatus.Waiting
      })
      await app.cache.initLoadPendingJobsFromDb()
      await submitAll()

      expect(horde.submissions[0].params.n).toBe(20)
    })
  })

  describe('saving images', () => {
    it('caps six chunks at five and still polls every accepted ID after reducing the limit', async () => {
      await queue({ numImages: 120 })
      await submitAll()
      expect(horde.submissions).toHaveLength(5)
      app.AppSettings.set('maxConcurrency', 1)
      horde.finishAll('horde-1')
      horde.fetch.mockClear()
      await app.controller.checkMultiPendingJobs()
      expect(
        horde.fetch.mock.calls.filter(([url]) => url.includes('/check/'))
      ).toHaveLength(5)
      expect(await savedImages()).toHaveLength(20)
      await app.controller.createImageJobs()
      expect(horde.submissions).toHaveLength(5)
    })

    it('reserves the last slot atomically during overlapping claims', async () => {
      app.AppSettings.set('maxConcurrency', 1)
      await queue({ numImages: 40 })
      const claims = await Promise.all(
        allCached().map((row) =>
          app.batches.claimPendingJobForSubmission(row.id, row.jobId)
        )
      )
      expect(claims.filter(Boolean)).toHaveLength(1)
    })

    it('reconciles a batch submitted after this tab opened', async () => {
      await queue({ numImages: 3 })
      await submitAll()
      const service = new AbortController()
      await app.controller.initPendingJobService(service.signal)
      try {
        app.cache.resetPendingCache()
        horde.finishAll('horde-1')
        window.dispatchEvent(new Event('focus'))
        await waitFor(async () => expect(await savedImages()).toHaveLength(3))
        expect(horde.submissions).toHaveLength(1)
      } finally {
        service.abort()
      }
    })

    it.each([
      ['cancel', true],
      ['cancel', false],
      ['retry', true],
      ['removed', true],
      ['superseded', true],
      ['removed', false],
      ['superseded', false]
    ] as const)(
      'preserves accepted work after a slow POST (%s, batching=%s)',
      async (action, batching) => {
        app.AppSettings.set('batchImageRequests', batching)
        await queue({ numImages: batching ? 3 : 1 })
        const fetch = horde.fetch.getMockImplementation()!
        let release!: () => void
        const gate = new Promise<void>((resolve) => {
          release = resolve
        })
        horde.fetch.mockImplementationOnce(async (...args) => {
          const result = await fetch(...args)
          await gate
          return result
        })
        const sending = submitAll()
        let id!: number
        try {
          await waitFor(() => expect(horde.submissions).toHaveLength(1))
          advance(125000)
          await app.cache.initLoadPendingJobsFromDb()
          const row = allCached()[0]
          id = row.id
          expect(row.jobStatus).toBe(JobStatus.Requested)
          horde.finish('horde-1', 1)
          if (action === 'cancel') await app.batchJobs.cancelPendingJob(row)
          if (action === 'retry')
            await app.batchJobs.retryPendingJob({
              ...row,
              jobStatus: JobStatus.Error
            })
          // Simulate a tab running an older client removing or replacing its stale claim.
          if (action === 'removed') await app.dexie.pending.delete(id)
          if (action === 'superseded')
            await app.dexie.pending.update(id, {
              jobId: 'replacement',
              jobStatus: JobStatus.Queued
            })
        } finally {
          release()
          await sending
        }
        if (action === 'retry') {
          horde.finishAll('horde-1')
          await poll()
          expect(await savedImages()).toHaveLength(3)
          expect(horde.deletes).toEqual([])
        } else {
          expect(horde.deletes).toEqual(['horde-1'])
          expect(await savedImages()).toHaveLength(1)
        }
        if (action === 'superseded')
          expect((await app.dexie.pending.get(id)).jobId).toBe('replacement')
        expect(horde.submissions).toHaveLength(1)
      }
    )
    it.each([
      [429, true],
      [403, true],
      [429, false],
      [403, false]
    ] as const)(
      'ignores a delayed %s after a replacement claims the row (batching=%s)',
      async (status, batching) => {
        app.AppSettings.set('batchImageRequests', batching)
        await queue({ numImages: batching ? 3 : 1 })
        const waiting = allCached()[0]
        let release!: () => void
        horde.fetch.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = () =>
                resolve(response(status, { message: 'old request rejected' }))
            })
        )
        const sending = app.imageCache.sendJobToApi(waiting)
        await waitFor(() => expect(release).toBeDefined())
        const current = await app.dexie.pending.get(waiting.id)
        await app.dexie.pending.update(waiting.id, {
          requestedAt: current.requestedAt + 1
        })
        const siblingId = await app.dexie.pending.add({
          ...waiting,
          id: undefined,
          jobId: 'sibling'
        })
        release()
        await sending
        expect(await app.dexie.pending.get(waiting.id)).toMatchObject({
          requestedAt: current.requestedAt + 1,
          jobStatus: JobStatus.Requested
        })
        expect(app.cache.getPendingJob(waiting.jobId)).toMatchObject({
          requestedAt: current.requestedAt + 1,
          jobStatus: JobStatus.Requested
        })
        expect((await app.dexie.pending.get(siblingId)).jobStatus).toBe(
          JobStatus.Waiting
        )
      }
    )

    it('backs off a failed DELETE and resumes cancellation after reload', async () => {
      await submitBatch(3)
      const row = app.cache.getPendingJob('horde-1')
      horde.finish('horde-1', 1)
      horde.fetch.mockResolvedValueOnce(response(503))
      await app.batchJobs.cancelPendingJob(row)
      const stored = await app.dexie.pending.get(row.id)
      expect(stored.batchCancelRequested).toBe(true)
      expect(stored.batchCancelRetryAt).toBeGreaterThan(Date.now())
      const calls = horde.fetch.mock.calls.length
      app.cache.resetPendingCache()
      await app.cache.initLoadPendingJobsFromDb()
      await app.batchJobs.checkBatchJob(app.cache.getPendingJob('horde-1'))
      expect(horde.fetch).toHaveBeenCalledTimes(calls)
      await poll()
      expect(horde.deletes).toEqual(['horde-1'])
      expect(await savedImages()).toHaveLength(1)
      expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
    })

    it.each([
      [false, true],
      [true, true],
      [false, false],
      [true, false]
    ])(
      'recovers the accepted ID after a failed acknowledgement write (reload=%s, batching=%s)',
      async (reload, batching) => {
        app.AppSettings.set('batchImageRequests', batching)
        const count = batching ? 3 : 1
        await queue({ numImages: count })
        const put = app.dexie.pending.put.bind(app.dexie.pending)
        const write = jest
          .spyOn(app.dexie.pending, 'put')
          .mockImplementation((...args: any[]) => {
            if (args[0].jobId === 'horde-1')
              throw new DOMException('Storage full', 'QuotaExceededError')
            return put(...args)
          })
        await submitAll()
        write.mockRestore()
        expect(horde.submissions).toHaveLength(1)
        expect(allCached()[0].jobStatus).toBe(JobStatus.Requested)
        advance(180000)
        if (reload) {
          jest.resetModules()
          app = load()
          stubBrowserImageHelpers()
          await app.cache.initLoadPendingJobsFromDb()
        } else {
          await app.controller.recoverClaims()
        }
        await submitAll()
        const recovered = app.cache.getPendingJob('horde-1')
        expect(recovered.jobStatus).toBe(JobStatus.Queued)
        expect(recovered.batchSize).toBe(batching ? 3 : undefined)
        horde.finishAll('horde-1')
        await poll()
        expect(await savedImages()).toHaveLength(count)
        expect(horde.submissions).toHaveLength(1)
      }
    )

    it('recovers a stored acceptance receipt after the claim is removed and the tab reloads', async () => {
      await queue({ numImages: 3 })
      const claim = allCached()[0]
      const put = app.dexie.pending.put.bind(app.dexie.pending)
      const write = jest
        .spyOn(app.dexie.pending, 'put')
        .mockImplementation((...args: any[]) => {
          if (args[0].jobId === 'horde-1')
            throw new DOMException('Storage full', 'QuotaExceededError')
          return put(...args)
        })
      await submitAll()
      write.mockRestore()
      await app.dexie.pending.delete(claim.id)
      horde.finish('horde-1', 1)
      jest.resetModules()
      app = load()
      stubBrowserImageHelpers()
      await app.cache.initLoadPendingJobsFromDb()
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        batchSize: 3,
        batchCancelRequested: true
      })
      await poll()
      expect(await savedImages()).toHaveLength(1)
      expect(horde.deletes).toEqual(['horde-1'])
      expect(horde.submissions).toHaveLength(1)
    })

    it('resumes the polling pass after a backup takes the write lock', async () => {
      await submitBatch(3)
      await queue({ numImages: 2 })
      await submitAll()
      horde.finishAll('horde-1')
      horde.finishAll('horde-2')
      const { OPERATION_KEY } = require('app/_backup/platform')
      const fetch = horde.fetch.getMockImplementation()!
      horde.fetch.mockImplementationOnce(async (...args) => {
        const result = await fetch(...args)
        localStorage.setItem(
          OPERATION_KEY,
          JSON.stringify({ expires: Date.now() + 60000 })
        )
        return result
      })
      try {
        await app.controller.checkMultiPendingJobs()
        expect(await savedImages()).toHaveLength(0)
      } finally {
        localStorage.removeItem(OPERATION_KEY)
      }
      await app.controller.checkMultiPendingJobs()
      expect(await savedImages()).toHaveLength(5)
      expect(horde.submissions).toHaveLength(2)
    })

    it('continues polling other jobs after one progress write rejects', async () => {
      await submitBatch(3)
      await queue({ numImages: 2 })
      await submitAll()
      horde.finishAll('horde-1')
      horde.finishAll('horde-2')
      jest
        .spyOn(app.dexie.pending, 'update')
        .mockRejectedValueOnce(
          new DOMException('Write interrupted', 'AbortError')
        )
      await app.controller.checkMultiPendingJobs()
      expect(await savedImages()).toHaveLength(2)
      await app.controller.checkMultiPendingJobs()
      expect(await savedImages()).toHaveLength(5)
    })

    it('keeps waiting siblings when the first check of an accepted chunk throws', async () => {
      await queue({ numImages: 45 })
      jest
        .spyOn(app.dexie.pending, 'update')
        .mockRejectedValueOnce(
          new DOMException('Write interrupted', 'AbortError')
        )
      await submitAll()
      expect(horde.submissions.map((body) => body.params.n)).toEqual([
        20, 20, 5
      ])
      expect(allCached().some((row) => row.jobStatus === JobStatus.Error)).toBe(
        false
      )
    })
    it('a different failed POST leaves acknowledged queued work pollable', async () => {
      await submitBatch(3)
      const active = app.cache.getPendingJob('horde-1')
      app.cache.updatePendingJobV2({ ...active, jobStatus: JobStatus.Queued })
      await queue({ numImages: 2, parentJobId: 'different-parent' })
      horde.fetch.mockResolvedValueOnce(
        response(400, { message: 'invalid params' })
      )
      await submitAll()
      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(
        JobStatus.Queued
      )
    })

    it('failed local chunk insert cannot claim full submission success', async () => {
      // Force a native primary-key collision partway through the bulk insert.
      const duplicateKey = () => 17
      app.dexie.pending.hook('creating', duplicateKey)
      try {
        const result = await app.createImageJob(request({ numImages: 45 }))
        expect(result.success).not.toBe(true)
        expect(allCached()).toEqual([])
        expect(await app.dexie.pending.count()).toBe(0)
      } finally {
        app.dexie.pending.hook('creating').unsubscribe(duplicateKey)
      }

      const input = Object.assign(request({ numImages: 45 }), { id: 9000 })
      await app.pendingUtils.createPendingJob(input)
      const rows = await app.dexie.pending.toArray()
      expect(input.id).toBe(9000)
      expect(rows.some((row: any) => row.id === input.id)).toBe(false)
      expect(rows.map((row: any) => row.batchSize)).toEqual([20, 20, 5])
      expect(allCached()).toEqual(rows)
    })
    it('keeps idle polls cheap and publishes progress and cancellation from another tab', async () => {
      await queue({ numImages: 3 })
      await submitAll()
      await poll()
      const revision = app.cache.pendingJobsRevision()
      await poll()
      expect(app.cache.pendingJobsRevision()).toBe(revision)

      horde.finish('horde-1', 1)
      await poll()
      expect(app.cache.getPendingJob('horde-1').batchFinished).toBe(1)
      const progressed = app.cache.pendingJobsRevision()
      expect(progressed).toBeGreaterThan(revision)

      const row = app.cache.getPendingJob('horde-1')
      await app.dexie.pending.update(row.id, {
        batchCancelRequested: true,
        batchCancelRetryAt: Date.now() + 120000
      })
      await poll()
      expect(app.cache.getPendingJob(row.jobId).batchCancelRequested).toBe(true)
      expect(app.cache.pendingJobsRevision()).toBe(progressed + 1)
      await poll()
      expect(app.cache.pendingJobsRevision()).toBe(progressed + 1)
    })

    it('retains a way to track or cancel a POST still in flight', async () => {
      await queue({ numImages: 3 })
      const fetch = horde.fetch.getMockImplementation()!
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      horde.fetch.mockImplementationOnce(async (...args) => {
        const result = await fetch(...args)
        await gate
        return result
      })
      const submission = submitAll()
      await waitFor(() => expect(horde.submissions).toHaveLength(1))
      const job = allCached()[0]
      expect(job.jobStatus).toBe(JobStatus.Requested)
      await app.batchJobs.cancelPendingJob(job, true)
      release()
      await submission
      expect(horde.deletes).toEqual(['horde-1'])
      expect(await app.dexie.pending.count()).toBe(0)
    })

    it.each([true, false])(
      'keeps the warning if cancellation races an unconfirmed POST with batching=%s',
      async (batching) => {
        app.AppSettings.set('batchImageRequests', batching)
        await queue({ numImages: batching ? 2 : 1 })
        let timeout!: () => void
        horde.fetch.mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              timeout = () =>
                reject(new DOMException('Timed out', 'TimeoutError'))
            })
        )
        const submission = submitAll()
        await waitFor(() => expect(timeout).toBeDefined())
        await app.batchJobs.cancelPendingJob(allCached()[0])
        timeout()
        await submission
        await app.cache.initLoadPendingJobsFromDb()
        expect(allCached()).toEqual([
          expect.objectContaining({
            jobStatus: JobStatus.Error,
            batchCancelRequested: true,
            errorMessage: expect.stringContaining('extra kudos')
          })
        ])
      }
    )

    it('honors a cancellation from a stale waiting card when the POST is rate limited', async () => {
      await queue({ numImages: 2 })
      const waiting = allCached()[0]
      let rejectPost!: () => void
      horde.fetch.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            rejectPost = () => resolve(response(429, {}))
          })
      )
      const submission = submitAll()
      await waitFor(() => expect(rejectPost).toBeDefined())
      await app.batchJobs.cancelPendingJob(waiting)
      rejectPost()
      await submission
      expect(allCached()).toEqual([])
      expect(await app.dexie.pending.count()).toBe(0)
      expect(horde.submissions).toEqual([])
    })

    it('stale poll cannot strand images returned from DELETE', async () => {
      await submitBatch(3)
      advance(61000)
      horde.finish('horde-1', 1)
      mockImages.validUrls = new Set()
      let release!: () => void
      horde.fetch.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve(response(404))
          })
      )
      const checking = poll()
      await waitFor(() => expect(release).toBeDefined())
      await app.batchJobs.cancelPendingJob(app.cache.getPendingJob('horde-1'))
      expect(
        app.cache.getPendingJob('horde-1').batchCancelStatus.generations
      ).toHaveLength(1)
      release()
      await checking
      expect(app.cache.getPendingJob('horde-1').jobStatus).not.toBe(
        JobStatus.Error
      )
      mockImages.validUrls = null
      await poll()
      expect(await savedImages()).toHaveLength(1)
    })

    it('redraws a random sampler per image per selected model', async () => {
      const draw = jest
        .spyOn(app.CreateImageRequest, 'getRandomSampler')
        .mockReturnValue('k_euler')
      await queue({
        numImages: 3,
        sampler: 'random',
        models: ['Deliberate', 'Other']
      })
      expect(allCached()).toHaveLength(6)
      expect(draw).toHaveBeenCalledTimes(6)
    })
    const submitBatch = async (numImages = 3, overrides = {}) => {
      await queue({ numImages, seed: '', ...overrides })
      await submitAll()
      expect(app.cache.getPendingJob('horde-1')).toBeTruthy()
    }

    it('saves every image as its own library entry', async () => {
      await submitBatch(3)
      horde.finishAll('horde-1')

      const result = await poll()

      expect(result).toMatchObject({ success: true, newImage: true })
      const saved = await savedImages()
      expect(saved).toHaveLength(3)
      saved.forEach((image: any, index: number) => {
        expect(image).toMatchObject({
          jobId: `horde-1-img-${index}`,
          hordeImageId: `horde-1-img-${index}`,
          hordeRequestId: 'horde-1',
          batchIndex: index,
          seed: String(1000 + index),
          base64String: 'STAMPED',
          thumbnail: 'THUMBNAIL',
          jobStatus: JobStatus.Done,
          kudos: 10,
          prompt: expect.stringContaining('a cat in a hat')
        })
        expect(image.batchSize).toBeUndefined()
        expect(image.generations).toBeUndefined()
      })
      // One parent groups them as related images, as before.
      expect(new Set(saved.map((image: any) => image.parentJobId)).size).toBe(1)
    })

    it('replaces the request row with one done row per image', async () => {
      await submitBatch(3)
      horde.finishAll('horde-1')

      await poll()

      expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
      const done = allCached().filter((job) => job.jobStatus === JobStatus.Done)
      expect(done.map((job) => job.jobId).sort()).toEqual([
        'horde-1-img-0',
        'horde-1-img-1',
        'horde-1-img-2'
      ])
      await waitFor(async () => {
        const rows = await app.dexie.pending.toArray()
        expect(rows.map((row: any) => row.jobId).sort()).toEqual([
          'horde-1-img-0',
          'horde-1-img-1',
          'horde-1-img-2'
        ])
      })

      // They survive a reload, like single-image done rows.
      app.cache.resetPendingCache()
      await app.cache.initLoadPendingJobsFromDb()
      expect(allCached()).toHaveLength(3)
    })

    it('flags the first new image as ready', async () => {
      await submitBatch(2)
      horde.finishAll('horde-1')

      await poll()

      expect(app.appStore.appInfoStore.state.newImageReady).toBe(
        'horde-1-img-0'
      )
    })

    it('saves images as they finish, without duplicates', async () => {
      await submitBatch(4)
      horde.finish('horde-1', 1)

      await poll()

      expect(await savedImages()).toHaveLength(1)
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Processing,
        batchSavedIds: ['horde-1-img-0'],
        batchFinished: 1
      })

      await poll()
      expect(await savedImages()).toHaveLength(1)

      horde.finish('horde-1', 2)
      await poll()
      expect(await savedImages()).toHaveLength(3)

      horde.finishAll('horde-1')
      await poll()
      expect((await savedImages()).map((image: any) => image.jobId)).toEqual([
        'horde-1-img-0',
        'horde-1-img-1',
        'horde-1-img-2',
        'horde-1-img-3'
      ])
      expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
    })

    it('splits the running kudos total across images however they arrive', async () => {
      await submitBatch(4)
      horde.finish('horde-1', 1)
      await poll()
      horde.finish('horde-1', 3)
      await poll()

      const kudos = (await savedImages()).map((image: any) => image.kudos)
      expect(kudos).toEqual([10, 10, 10, 10])
      expect(kudos.reduce((sum: number, k: number) => sum + k, 0)).toBe(40)
    })

    it('does not bring back a card the user dismissed mid-batch', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 1)
      await poll()
      app.cache.deletePendingJob('horde-1-img-0')

      horde.finishAll('horde-1')
      await poll()

      const cards = () =>
        allCached()
          .filter((job) => job.jobStatus === JobStatus.Done)
          .map((job) => job.jobId)
          .sort()
      expect(cards()).toEqual(['horde-1-img-1', 'horde-1-img-2'])
      await waitFor(async () => {
        const rows = await app.dexie.pending.toArray()
        expect(rows.map((row: any) => row.jobId).sort()).toEqual([
          'horde-1-img-1',
          'horde-1-img-2'
        ])
      })
      expect(await savedImages()).toHaveLength(3)
    })

    it('fetches finished images at most every 15 seconds while running', async () => {
      await submitBatch(4)
      horde.finish('horde-1', 1)
      await poll()
      const calls = horde.statusCalls
      jest.resetModules()
      app = load()
      stubBrowserImageHelpers()
      await app.cache.initLoadPendingJobsFromDb()

      horde.finish('horde-1', 1)
      clockOffset += 1000
      await app.imageCache.checkCurrentJob(app.cache.getPendingJob('horde-1'))

      expect(horde.statusCalls).toBe(calls)
    })

    it('does not fetch images before any are finished', async () => {
      await submitBatch(3)

      await poll()

      expect(horde.statusCalls).toBe(0)
      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(
        JobStatus.Processing
      )
    })

    it('saves the rest when one image is censored, and retries only that one', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 1)
      horde.finish('horde-1', 1, { censored: true, state: 'censored' })
      horde.finish('horde-1', 1)

      await poll()

      expect((await savedImages()).map((image: any) => image.jobId)).toEqual([
        'horde-1-img-0',
        'horde-1-img-2'
      ])
      const row = app.cache.getPendingJob('horde-1')
      expect(row).toMatchObject({ jobStatus: JobStatus.Error, batchSize: 1 })
      expect(row.errorMessage).toBe(
        "2 of 3 images were saved. 1 couldn't be: 1 censored by the worker. Retry to request 1 more."
      )

      // Retry, as the pending page does.
      app.cache.updatePendingJobV2({ ...row, jobStatus: JobStatus.Waiting })
      await submitAll()

      expect(horde.submissions).toHaveLength(2)
      expect(horde.submissions[1].params.n).toBe(1)
    })

    it('fails the request when every image is censored', async () => {
      await submitBatch(2)
      horde.finish('horde-1', 2, { censored: true, state: 'censored' })

      await poll()

      expect(await savedImages()).toHaveLength(0)
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Error,
        batchSize: 2,
        errorMessage:
          'None of the 2 images could be saved: 2 censored by the worker. Retry?'
      })
    })

    it('keeps the images a faulted request finished', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 1)
      horde.requests.get('horde-1')!.faulted = true

      await poll()

      expect(await savedImages()).toHaveLength(1)
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Error,
        batchSize: 2
      })
      expect(app.cache.getPendingJob('horde-1').errorMessage).toContain(
        '2 failed on the worker'
      )
    })

    it('counts images the Horde never returned as missing', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 2)
      // Done, but with fewer images than requested.
      horde.requests.get('horde-1')!.n = 2

      await poll()

      expect(await savedImages()).toHaveLength(2)
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Error,
        batchSize: 1
      })
      expect(app.cache.getPendingJob('horde-1').errorMessage).toContain(
        '1 not returned by AI Horde'
      )
    })

    it('keeps retrying an image that fails to download, then saves it', async () => {
      await submitBatch(2)
      horde.finishAll('horde-1')
      mockImages.validUrls = new Set(['https://r2.example.com/horde-1-0.webp'])

      await poll()

      expect(await savedImages()).toHaveLength(1)
      expect(app.cache.getPendingJob('horde-1').jobStatus).not.toBe(
        JobStatus.Error
      )

      mockImages.validUrls = null
      await poll()

      expect(await savedImages()).toHaveLength(2)
      expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
    })

    it('recovers known URLs after reload and a 404 without a new paid request', async () => {
      await submitBatch(2)
      horde.finishAll('horde-1')
      mockImages.validUrls = new Set(['https://r2.example.com/horde-1-0.webp'])
      await poll()
      const row = app.cache.getPendingJob('horde-1')
      expect(row.batchFirstFailures['horde-1-img-1']).toBeGreaterThan(0)
      expect(row.batchKudosTotal).toBe(20)
      app.dexie.close()
      jest.resetModules()
      app = load()
      stubBrowserImageHelpers()
      await app.cache.initLoadPendingJobsFromDb()
      horde.requests.get('horde-1')!.gone = true
      mockImages.validUrls = null
      await poll()
      const images = await savedImages()
      expect(images.map((image: any) => image.kudos)).toEqual([10, 10])
      expect(images[1]).not.toHaveProperty('batchResult')
      expect(images[1]).not.toHaveProperty('batchFirstFailures')
      expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
      expect(horde.submissions).toHaveLength(1)
    })

    it('shares three download slots and polls another request before release', async () => {
      await submitBatch(5)
      await queue({ numImages: 2 })
      await submitAll()
      horde.finishAll('horde-1')
      horde.finishAll('horde-2')
      const download = require('app/_api/getFinishedImage').fetchImageFromUrl
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      download.mockImplementation(async () => {
        await gate
        return 'RAW'
      })
      const pass = app.controller.checkMultiPendingJobs()
      try {
        await waitFor(() => expect(horde.statusCalls).toBe(2))
        expect(download).toHaveBeenCalledTimes(3)
      } finally {
        release()
        await pass
      }
      expect(await savedImages()).toHaveLength(7)
    })

    it('sends all queued cancellations before the first result downloads', async () => {
      await submitBatch(2)
      await queue({ numImages: 2 })
      await submitAll()
      for (const row of allCached()) {
        await app.cache.updatePendingJobV2({
          ...row,
          jobStatus: JobStatus.Queued
        })
        horde.finish(row.jobId, 1)
      }
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      require('app/_api/getFinishedImage').fetchImageFromUrl.mockImplementation(
        async () => {
          await gate
          return 'RAW'
        }
      )
      const clearing = app.clearPendingJobs('pending')
      try {
        await waitFor(() => expect(horde.deletes).toHaveLength(2))
      } finally {
        release()
        await clearing
      }
      expect(await savedImages()).toHaveLength(2)
    })

    it('keeps the two-minute deadline and full cost across reload and a paid retry', async () => {
      await submitBatch(2)
      horde.finishAll('horde-1')
      mockImages.validUrls = new Set(['https://r2.example.com/horde-1-0.webp'])
      await poll()

      app.dexie.close()
      jest.resetModules()
      app = load()
      stubBrowserImageHelpers()
      await app.cache.initLoadPendingJobsFromDb()
      advance(2 * 60 * 1000)
      await poll()

      expect(await savedImages()).toHaveLength(1)
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Error,
        batchSize: 1
      })
      expect(app.cache.getPendingJob('horde-1').errorMessage).toContain(
        '1 failed to download'
      )
      expect((await savedImages())[0]).toMatchObject({
        kudos: 20,
        hordeRequestKudos: 20
      })
      const failed = app.cache.getPendingJob('horde-1')
      expect(failed.batchKudosTotal).toBe(20)
      expect(failed.batchResult).toBeUndefined()
      await app.batchJobs.retryPendingJob(failed)
      await submitAll()
      expect(horde.submissions.map((body) => body.params.n)).toEqual([2, 1])
      mockImages.validUrls = null
      horde.finishAll('horde-2')
      await poll('horde-2')
      expect((await savedImages()).map((image: any) => image.kudos)).toEqual([
        20, 10
      ])
    })

    it('does not save an image another tab already saved', async () => {
      await submitBatch(2)
      horde.finishAll('horde-1')
      await app.dexie.completed.add({
        jobId: 'horde-1-img-0',
        kudos: 10,
        timestamp: Date.now()
      })

      await poll()

      const saved = await savedImages()
      expect(saved.map((image: any) => image.kudos)).toEqual([10, 10])
      expect(saved.map((image: any) => image.jobId)).toEqual([
        'horde-1-img-0',
        'horde-1-img-1'
      ])
      expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
    })

    it('saves the same images once when two tabs poll together', async () => {
      await submitBatch(3)
      horde.finishAll('horde-1')
      const job = app.cache.getPendingJob('horde-1')

      advance(20000)
      await Promise.all([
        app.batchJobs.checkBatchJob({ ...job }),
        app.batchJobs.checkBatchJob({ ...job })
      ])

      expect(await savedImages()).toHaveLength(3)
      expect(
        await app.dexie.settings.where({ name: 'pendingImageCount' }).count()
      ).toBe(3)
      await waitFor(async () => {
        expect(await app.dexie.pending.count()).toBe(3)
      })
    })

    it('rolls back the gallery write when its card fails and retries both together', async () => {
      await submitBatch(2)
      horde.finishAll('horde-1')
      jest
        .spyOn(app.dexie.pending, 'add')
        .mockRejectedValueOnce(new DOMException('Full', 'QuotaExceededError'))
      expect(await poll()).toEqual({ success: false })
      expect(await savedImages()).toHaveLength(0)
      const counts = app.dexie.settings.where({ name: 'pendingImageCount' })
      expect(await counts.count()).toBe(0)
      expect(await app.dexie.pending.count()).toBe(1)
      app.appStore.setStorageQuotaLimit(false)
      await poll()
      expect(await counts.count()).toBe(2)
      const cards = await app.dexie.pending.toArray()
      expect(cards).toHaveLength(2)
      for (const card of cards) {
        expect(card.thumbnail).toBe('THUMBNAIL')
        expect(card).not.toHaveProperty('base64String')
        expect(card).not.toHaveProperty('source_image')
      }
      expect(
        (await savedImages()).map(
          (image: { base64String: string }) => image.base64String
        )
      ).toEqual(['STAMPED', 'STAMPED'])
      expect(horde.submissions).toHaveLength(1)
    })

    it('keeps the request when storage is full, then saves it', async () => {
      await submitBatch(2)
      horde.finishAll('horde-1')
      const write = jest
        .spyOn(app.dexie.completed, 'put')
        .mockRejectedValueOnce(
          new DOMException('Storage full', 'QuotaExceededError')
        )

      expect(await poll()).toEqual({ success: false })
      write.mockRestore()
      expect(app.cache.getPendingJob('horde-1')).toBeTruthy()
      expect(app.appStore.appInfoStore.state.storageQuotaLimit).toBe(true)

      app.appStore.setStorageQuotaLimit(false)
      await poll()

      expect(await savedImages()).toHaveLength(2)
      expect(horde.submissions).toHaveLength(1)
    })

    it('recovers after the first post-submission check returns 404', async () => {
      const fetch = horde.fetch.getMockImplementation()!
      horde.fetch.mockImplementationOnce(fetch)
      horde.fetch.mockResolvedValueOnce(response(404))
      await submitBatch(2)
      horde.finishAll('horde-1')
      await poll()
      expect(await savedImages()).toHaveLength(2)
      expect(horde.submissions).toHaveLength(1)
    })

    it('waits a minute before failing a request the Horde does not know', async () => {
      await submitBatch(2)
      horde.requests.get('horde-1')!.gone = true

      await poll()
      expect(app.cache.getPendingJob('horde-1').jobStatus).not.toBe(
        JobStatus.Error
      )

      advance(60 * 1000)
      await poll()
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Error,
        batchSize: 2
      })
    })

    it('keeps an acknowledged batch during stale queue cleanup', async () => {
      await submitBatch(2)
      const job = app.cache.getPendingJob('horde-1')
      app.cache.updatePendingJobV2({ ...job, jobStatus: JobStatus.Queued })
      await app.clearPendingJobs('stale')
      app.cache.resetPendingCache()
      await app.cache.initLoadPendingJobsFromDb()
      horde.finishAll('horde-1')
      await poll()
      expect(await savedImages()).toHaveLength(2)
      expect(horde.submissions).toHaveLength(1)
    })

    it('keeps saved images when the Horde drops a part-finished request', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 1)
      await poll()
      horde.requests.get('horde-1')!.gone = true

      await poll()

      expect(await savedImages()).toHaveLength(1)
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Error,
        batchSize: 2
      })
    })

    it.each([true, false])(
      'stale error actions cannot affect a retry with batching=%s',
      async (batching) => {
        app.AppSettings.set('batchImageRequests', batching)
        await queue({ numImages: 1 })
        const waiting = allCached()[0]
        horde.fetch.mockResolvedValueOnce(response(400, { message: 'invalid' }))
        await submitAll()
        const failed = allCached()[0]
        expect(failed.jobStatus).toBe(JobStatus.Error)
        await app.batchJobs.retryPendingJob(failed)
        await app.batchJobs.cancelPendingJob(failed)
        const retry = allCached()[0]
        expect(retry.jobId).not.toBe(waiting.jobId)
        await submitAll()
        await app.batchJobs.cancelPendingJob(failed)
        await app.batchJobs.retryPendingJob(failed)
        await app.batchJobs.cancelPendingJob(waiting)
        const active = allCached()[0]
        expect(active.jobId).toBe('horde-1')
        expect(horde.deletes).toEqual([])
        await app.batchJobs.retryPendingJob(active)
        await submitAll()
        expect(horde.submissions).toHaveLength(1)
        expect((await app.dexie.pending.get(active.id)).jobId).toBe('horde-1')
        if (batching) {
          await app.batchJobs.cancelPendingJob(retry)
          expect(horde.deletes).toEqual(['horde-1'])
        }
      }
    )

    it('skips a batch that started processing after Clear Pending selected it', async () => {
      await submitBatch(2)
      const selected = app.cache.getPendingJob('horde-1')
      await app.dexie.pending.update(selected.id, {
        jobStatus: JobStatus.Processing
      })
      await app.batchJobs.cancelPendingJob(selected, false, 'queued-only')
      expect(horde.deletes).toEqual([])
      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(
        JobStatus.Processing
      )
      await app.batchJobs.cancelPendingJob(selected)
      expect(horde.deletes).toEqual(['horde-1'])
    })

    it.each([
      ['check', 'headers'],
      ['check', 'body'],
      ['status', 'headers'],
      ['status', 'body'],
      ['DELETE', 'headers'],
      ['DELETE', 'body']
    ])(
      'recovers after stalled %s %s without resubmitting',
      async (operation, phase) => {
        await submitBatch(2)
        await queue({ numImages: 2 })
        await submitAll()
        horde.finishAll('horde-1')
        horde.finishAll('horde-2')
        const original = horde.fetch.getMockImplementation()!
        const schedule = global.setTimeout
        jest
          .spyOn(global, 'setTimeout')
          .mockImplementation(((
            callback: any,
            delay?: number,
            ...args: any[]
          ) =>
            schedule(
              callback,
              delay === 30000 ? 20 : delay,
              ...args
            )) as typeof setTimeout)
        let aborted = false
        horde.fetch.mockImplementation(async (url, options) => {
          const result = await original(url, options)
          const endpoint =
            options?.method === 'DELETE' ? 'DELETE' : url.split('/').at(-2)
          if (aborted || !url.endsWith('/horde-1') || endpoint !== operation)
            return result
          const stall = () =>
            new Promise((_resolve, reject) => {
              options.signal.addEventListener(
                'abort',
                () => {
                  aborted = true
                  reject(new DOMException('Timed out', 'AbortError'))
                },
                { once: true }
              )
            })
          return phase === 'headers' ? stall() : { ...result, json: stall }
        })
        if (operation === 'DELETE') {
          await app.batchJobs.cancelPendingJob(
            app.cache.getPendingJob('horde-1')
          )
          expect(app.cache.getPendingJob('horde-1').batchCancelRequested).toBe(
            true
          )
        }
        await app.controller.checkMultiPendingJobs()
        expect(aborted).toBe(true)
        expect(
          (await savedImages()).map((row: any) => row.hordeRequestId)
        ).toEqual(['horde-2', 'horde-2'])
        app.dexie.close()
        jest.resetModules()
        app = load()
        stubBrowserImageHelpers()
        await app.cache.initLoadPendingJobsFromDb()
        await poll()
        expect((await savedImages()).map((row: any) => row.jobId)).toEqual([
          'horde-1-img-0',
          'horde-1-img-1',
          'horde-2-img-0',
          'horde-2-img-1'
        ])
        expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
        expect(horde.submissions).toHaveLength(2)
        if (operation === 'DELETE')
          expect(horde.deletes).toEqual(['horde-1', 'horde-1'])
      }
    )

    it('keeps saving and publishing progress while one download is stalled', async () => {
      await submitBatch(6)
      horde.finishAll('horde-1')
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      require('app/_api/getFinishedImage').fetchImageFromUrl.mockImplementationOnce(
        async () => {
          await gate
          return 'RAW'
        }
      )
      const collecting = poll()
      try {
        await waitFor(() =>
          expect(app.cache.getPendingJob('horde-1').batchSavedIds).toHaveLength(
            5
          )
        )
        expect(await savedImages()).toHaveLength(5)
      } finally {
        release()
        await collecting
      }
      expect(await savedImages()).toHaveLength(6)
    })

    it('releases a stalled body read and saves the following generation', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 2)
      const api = require('app/_api/getFinishedImage')
      api.fetchImageFromUrl.mockRestore()
      const realDownload = api.fetchImageFromUrl
      jest
        .spyOn(api, 'fetchImageFromUrl')
        .mockResolvedValue('RAW')
        .mockImplementationOnce((url) => realDownload(url, 10))
      const original = horde.fetch.getMockImplementation()!
      horde.fetch.mockImplementation(async (url, options) => {
        if (url.includes('r2.example.com'))
          return {
            ok: true,
            blob: () =>
              new Promise((_resolve, reject) =>
                options.signal.addEventListener('abort', () =>
                  reject(new Error('aborted'))
                )
              )
          }
        return original(url, options)
      })
      await poll()
      expect((await savedImages()).map((row: any) => row.jobId)).toEqual([
        'horde-1-img-1'
      ])
      await app.batchJobs.cancelPendingJob(app.cache.getPendingJob('horde-1'))
      expect(horde.deletes).toEqual(['horde-1'])
    })

    it('keeps a queued batch when bulk cancellation fails and collects it on retry', async () => {
      await submitBatch(3)
      const job = app.cache.getPendingJob('horde-1')
      app.cache.updatePendingJobV2({ ...job, jobStatus: JobStatus.Queued })
      await queue({ numImages: 1 })
      horde.finish('horde-1', 1)
      horde.fetch.mockResolvedValueOnce(response(503))
      await app.clearPendingJobs('pending')
      expect(allCached().map((row) => row.jobId)).toEqual(['horde-1'])
      expect(await app.dexie.pending.count()).toBe(1)
      await app.clearPendingJobs('pending')
      expect(horde.deletes).toEqual(['horde-1'])
      expect(await savedImages()).toHaveLength(1)
    })

    it('recovers the final DELETE receipt after its first IndexedDB write fails and the page reloads', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 1)
      const update = app.dexie.pending.update.bind(app.dexie.pending)
      const failed = jest
        .spyOn(app.dexie.pending, 'update')
        .mockImplementation((...args: any[]) => {
          if (args[1].batchCancelStatus)
            throw new DOMException('Full', 'QuotaExceededError')
          return update(...args)
        })
      await app.batchJobs.cancelPendingJob(app.cache.getPendingJob('horde-1'))
      failed.mockRestore()
      expect(
        Object.keys(localStorage).some((k) =>
          k.startsWith('ArtBotBatchCancellation:')
        )
      ).toBe(true)
      horde.requests.get('horde-1')!.gone = true
      jest.resetModules()
      app = load()
      stubBrowserImageHelpers()
      await app.cache.initLoadPendingJobsFromDb()
      await poll()
      expect(await savedImages()).toHaveLength(1)
      expect(horde.deletes).toEqual(['horde-1'])
      expect(
        Object.keys(localStorage).some((k) =>
          k.startsWith('ArtBotBatchCancellation:')
        )
      ).toBe(false)
    })

    it('reopens expired downloads when DELETE returns a working URL', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 1)
      horde.finish('horde-1', 1, { censored: true })
      mockImages.validUrls = new Set()
      await poll()
      advance(125000)
      await poll()
      const row = app.cache.getPendingJob('horde-1')
      expect(row.batchFailures).toContainEqual({
        id: 'horde-1-img-0',
        reason: 'download'
      })
      const generations = horde.requests.get('horde-1')!.generations
      generations[0].img = 'https://r2.example.com/fresh.webp'
      generations[1].censored = false
      mockImages.validUrls = new Set(generations.map((gen) => gen.img))
      await app.batchJobs.cancelPendingJob(row)
      expect((await savedImages()).map((image: any) => image.jobId)).toEqual([
        'horde-1-img-0'
      ])
      expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
    })

    it('collects a previously unavailable URL when cancellation returns 404', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 1)
      mockImages.validUrls = new Set()
      await poll()
      mockImages.validUrls = null
      horde.requests.get('horde-1')!.gone = true
      advance(61000)
      await app.batchJobs.cancelPendingJob(app.cache.getPendingJob('horde-1'))
      expect(await savedImages()).toHaveLength(1)
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Error,
        batchSize: 2,
        errorMessage: expect.stringContaining("couldn't confirm")
      })
      expect(horde.submissions).toHaveLength(1)
    })

    it('keeps an unresolved cancellation visible and retries only missing images', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 1)
      await poll()
      advance(61000)
      horde.requests.get('horde-1')!.gone = true
      await app.batchJobs.cancelPendingJob(app.cache.getPendingJob('horde-1'))
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Error,
        batchSize: 2,
        errorMessage: expect.stringContaining("couldn't confirm")
      })
      expect(await savedImages()).toHaveLength(1)
    })

    it('uses the committed per-image checkpoint when the next session gets a 404', async () => {
      await submitBatch(3)
      const owner = app.cache.getPendingJob('horde-1')
      const image = {
        jobId: 'generation',
        hordeRequestId: owner.jobId,
        kudos: 7,
        models: [],
        thumbnail: 'thumb'
      }
      await app.batches.saveBatchImageAndCard(owner, image)
      await app.batches.saveBatchImageAndCard(owner, image)
      expect(await app.dexie.pending.get(owner.id)).toMatchObject({
        batchSavedIds: ['generation'],
        batchKudosAssigned: 7
      })
      horde.requests.get('horde-1')!.gone = true
      app.cache.resetPendingCache()
      await app.cache.initLoadPendingJobsFromDb()
      await poll()
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Error,
        batchSize: 2
      })
    })

    it('backs off expired download URLs across polls and reloads', async () => {
      await submitBatch(3)
      horde.finishAll('horde-1')
      mockImages.validUrls = new Set()
      await app.batchJobs.cancelPendingJob(app.cache.getPendingJob('horde-1'))
      app.cache.resetPendingCache()
      await app.cache.initLoadPendingJobsFromDb()
      const job = app.cache.getPendingJob('horde-1')
      const writes = jest.spyOn(app.dexie.pending, 'update')
      for (let i = 0; i < 10; i++) await app.batchJobs.checkBatchJob(job)
      expect(writes).not.toHaveBeenCalled()
      expect(horde.deletes).toHaveLength(1)
      mockImages.validUrls = null
      await poll()
      expect(await savedImages()).toHaveLength(3)
    })

    it.each([true, false])(
      'honors repeated POST rate limits before success (batching=%s)',
      async (enabled) => {
        app.AppSettings.set('batchImageRequests', enabled)
        await queue({ numImages: 1 })
        let elapsed = 0
        jest.spyOn(performance, 'now').mockImplementation(() => elapsed)
        for (const delay of [
          3000, 6000, 12000, 24000, 48000, 60000, 60000, 60000
        ]) {
          horde.fetch.mockResolvedValueOnce(response(429, {}))
          const before = horde.fetch.mock.calls.length
          await app.controller.createImageJobs()
          expect(horde.fetch).toHaveBeenCalledTimes(before + 1)
          elapsed += delay - 1
          advance(61000)
          await app.controller.createImageJobs()
          expect(horde.fetch).toHaveBeenCalledTimes(before + 1)
          expect(allCached()[0].jobStatus).toBe(JobStatus.Waiting)
          elapsed++
        }
        await submitAll()
        expect(horde.submissions).toHaveLength(1)

        // A successful POST resets the next backoff to three seconds.
        await queue({ numImages: 1 })
        horde.fetch.mockResolvedValueOnce(response(429, {}))
        await app.controller.createImageJobs()
        elapsed += 3000
        await submitAll()
        expect(horde.submissions).toHaveLength(2)
      }
    )

    it('resumes a cancelled batch from the stored DELETE response after quota recovery', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 2)
      jest
        .spyOn(app.dexie.completed, 'put')
        .mockRejectedValueOnce(
          new DOMException('Storage full', 'QuotaExceededError')
        )
      await app.batchJobs.cancelPendingJob(app.cache.getPendingJob('horde-1'))
      app.cache.resetPendingCache()
      await app.cache.initLoadPendingJobsFromDb()
      horde.requests.get('horde-1')!.gone = true
      app.appStore.setStorageQuotaLimit(false)
      await poll()
      expect(await savedImages()).toHaveLength(2)
      expect(horde.deletes).toEqual(['horde-1'])
      expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
    })

    it('saves finished images when a batch is cancelled', async () => {
      await submitBatch(3)
      horde.finish('horde-1', 1)
      await poll()
      horde.finish('horde-1', 1)

      await app.batchJobs.cancelPendingJob(app.cache.getPendingJob('horde-1'))

      expect(horde.deletes).toEqual(['horde-1'])
      expect(await savedImages()).toHaveLength(2)
      expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
      await waitFor(async () => {
        const rows = await app.dexie.pending.toArray()
        expect(rows.map((row: any) => row.jobId).sort()).toEqual([
          'horde-1-img-0',
          'horde-1-img-1'
        ])
      })
    })

    it('deletes only the chosen image of a batch', async () => {
      await submitBatch(3)
      horde.finishAll('horde-1')
      await poll()

      await app.database.deleteCompletedImage('horde-1-img-1')

      expect((await savedImages()).map((image: any) => image.jobId)).toEqual([
        'horde-1-img-0',
        'horde-1-img-2'
      ])
    })

    it('rerolls an image from a batch as a single-image request', async () => {
      await submitBatch(2)
      horde.finishAll('horde-1')
      await poll()
      const [image] = await savedImages()

      await app.pendingUtils.createPendingRerollJob({
        ...image,
        jobStatus: JobStatus.Waiting,
        // As if built from a stale request row.
        batchSize: 2,
        batchSavedIds: ['x']
      })
      const reroll = allCached().find(
        (job) => job.jobStatus === JobStatus.Waiting
      )

      expect(reroll.batchSize).toBeUndefined()
      expect(reroll.batchSavedIds).toBeUndefined()
      expect(reroll.hordeRequestId).toBeUndefined()
      await submitAll()
      expect(horde.submissions[1].params.n).toBe(1)
    })

    it('favorites only the chosen image of a batch', async () => {
      await submitBatch(2)
      horde.finishAll('horde-1')
      await poll()

      await app.database.updateCompletedJobByJobId('horde-1-img-0', {
        favorited: true
      })

      const saved = await savedImages()
      expect(saved.map((image: any) => Boolean(image.favorited))).toEqual([
        true,
        false
      ])
    })
  })
})
