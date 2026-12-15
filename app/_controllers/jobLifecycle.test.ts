/**
 * @jest-environment ./test-utils/jsdomWithIndexedDb.js
 *
 * Runs the real queue, polling and IndexedDB code against a fake AI Horde.
 * Only canvas/EXIF helpers (which need a real browser) and telemetry are mocked.
 */
import 'fake-indexeddb/auto'
import { JobStatus } from '_types'

const mockImages = { isValid: true }

jest.mock('app/_utils/analytics', () => ({
  trackNewSession: jest.fn(async () => {})
}))

jest.mock('app/_api/telemetry', () => ({
  trackEvent: jest.fn(),
  trackGaEvent: jest.fn()
}))

jest.mock('app/_utils/primaryWindow', () => ({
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

const generation = (overrides = {}) => ({
  id: 'horde-image-id',
  img: 'https://r2.example.com/image.webp',
  seed: '4242',
  model: 'Deliberate',
  censored: false,
  worker_id: 'worker-id',
  worker_name: 'worker-name',
  ...overrides
})

const createFakeHorde = () => {
  const horde = {
    submissions: [] as Array<{ body: any; headers: any }>,
    submitResponses: [] as Array<any>,
    checkResponse: response(200, {
      done: false,
      waiting: 1,
      processing: 0,
      wait_time: 30,
      queue_position: 2,
      is_possible: true
    }) as any,
    statusResponse: response(200, {
      generations: [generation()],
      kudos: 10,
      shared: false
    }) as any,
    finishJob(): void {
      horde.checkResponse = response(200, {
        done: true,
        waiting: 0,
        processing: 0,
        wait_time: 0,
        is_possible: true
      })
    },
    fetch: jest.fn(async (url: string, options: any = {}): Promise<any> => {
      if (url.endsWith('/api/v2/generate/async')) {
        const number = horde.submissions.length + 1
        horde.submissions.push({
          body: JSON.parse(options.body),
          headers: options.headers
        })

        const scripted: any = horde.submitResponses.shift()
        if (scripted instanceof Error) throw scripted
        return scripted ?? response(202, { id: `horde-${number}`, kudos: 10 })
      }

      if (url.includes('/api/v2/generate/check/')) return horde.checkResponse
      if (url.includes('/api/v2/generate/status/')) return horde.statusResponse
      return response(200)
    })
  }

  return horde
}

// Stub the browser operations that need a real canvas after loading the modules.
const stubBrowserImageHelpers = () => {
  const imageUtils = require('app/_utils/imageUtils')
  const helperUtils = require('app/_utils/helperUtils')

  jest.spyOn(imageUtils, 'base64toBlob').mockImplementation(async () => ({
    addOrUpdateExifData: async () => 'stamped-blob'
  }))
  jest
    .spyOn(imageUtils, 'generateBase64Thumbnail')
    .mockImplementation(async () => 'THUMBNAIL')
  jest
    .spyOn(imageUtils, 'isBase64UrlImage')
    .mockImplementation(async () => mockImages.isValid)
  jest
    .spyOn(helperUtils, 'blobToBase64')
    .mockImplementation(async () => 'data:image/webp;base64,RAW')
}

const load = () => ({
  CreateImageRequest: require('app/_data-models/CreateImageRequest').default,
  AppSettings: require('app/_data-models/AppSettings').default,
  appStore: require('app/_store/appStore'),
  cache: require('app/_controllers/pendingJobsCache'),
  controller: require('app/_controllers/pendingJobsController'),
  database: require('app/_utils/db'),
  pending: require('app/_db/pendingJobs'),
  batches: require('app/_db/batchTransactions'),
  dexie: require('app/_db/dexie').db,
  imageCache: require('app/_utils/imageCache'),
  pendingUtils: require('app/_utils/pendingUtils')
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

describe('image job lifecycle', () => {
  let app: ReturnType<typeof load>
  let horde: ReturnType<typeof createFakeHorde>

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

  const queueJobs = async (overrides = {}) => {
    await app.pendingUtils.createPendingJob(request(overrides))
  }

  const submitJob = async (overrides = {}) => {
    await queueJobs(overrides)
    await app.controller.createImageJobs()
    return app.cache.getPendingJob('horde-1')
  }

  const allCached = () => app.cache.getAllPendingJobs() as any[]

  // Ignore abort deliberately. A stuck decoder or body reader must still
  // release the queue. Leave the IndexedDB timers alone.
  const stallRequest = async (
    endpoint: string,
    phase: string,
    run: () => Promise<unknown>
  ) => {
    const original = horde.fetch.getMockImplementation()!
    let signal: AbortSignal | undefined
    const stall = () => new Promise<never>(() => {})
    horde.fetch.mockImplementation(async (url, options) => {
      const res = await original(url, options)
      if (signal || !url.includes(endpoint)) return res
      signal = options.signal
      return phase === 'headers'
        ? stall()
        : { ...res, json: stall, blob: stall }
    })
    const schedule = global.setTimeout
    const timer = jest
      .spyOn(global, 'setTimeout')
      .mockImplementation(((callback: any, delay?: number, ...args: any[]) =>
        schedule(
          callback,
          delay === 30000 ? 20 : delay,
          ...args
        )) as typeof setTimeout)
    try {
      await run()
      expect(signal?.aborted).toBe(true)
    } finally {
      timer.mockRestore()
      horde.fetch.mockImplementation(original)
    }
  }

  beforeEach(async () => {
    jest.resetModules()
    localStorage.clear()
    mockImages.isValid = true

    horde = createFakeHorde()
    global.fetch = horde.fetch as any

    app = load()
    // Exercise the single-image queue, including submissions of several singles.
    app.AppSettings.set('batchImageRequests', false)
    stubBrowserImageHelpers()
    await Promise.all(app.dexie.tables.map((table: any) => table.clear()))
    app.cache.resetPendingCache()
  })

  afterEach(() => {
    app.dexie.close()
  })

  it('does not write startup defaults after a backup begins during initialization', async () => {
    let finish!: () => void
    require('app/_utils/analytics').trackNewSession.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve
      })
    )
    const { initAppSettings } = require('app/_utils/initArtBotAppSettings')
    const initializing = initAppSettings()
    localStorage.setItem(
      'ArtBotLibrarySelection:operation',
      JSON.stringify({ expires: Date.now() + 30000 })
    )
    finish()
    try {
      await expect(initializing).resolves.toBeUndefined()
    } finally {
      localStorage.removeItem('ArtBotLibrarySelection:operation')
    }
  })

  it('still initializes anonymous sharing when it is unset', async () => {
    const { initAppSettings } = require('app/_utils/initArtBotAppSettings')
    await initAppSettings()
    const AppSettings = require('app/_data-models/AppSettings').default
    expect(AppSettings.get('shareImagesExternally')).toBe(true)
  })

  it('does not republish existing preferences during another tab startup', async () => {
    const AppSettings = require('app/_data-models/AppSettings').default
    AppSettings.saveAll({
      v: '1',
      artbot_uuid: 'existing-user',
      shareImagesExternally: true,
      imageDownloadFormat: 'webp',
      extraLegacy: { keep: true }
    })
    const writes = jest.spyOn(Storage.prototype, 'setItem')
    const { initAppSettings } = require('app/_utils/initArtBotAppSettings')
    try {
      await initAppSettings()
      expect(writes.mock.calls.filter(([key]) => key === 'appConfig')).toEqual(
        []
      )
      expect(AppSettings.load()).toMatchObject({
        imageDownloadFormat: 'webp',
        extraLegacy: { keep: true }
      })
    } finally {
      writes.mockRestore()
    }
  })

  it('recovers a claim that ages out after a quick reload without resubmitting it', async () => {
    await app.dexie.pending.add({
      jobId: 'interrupted',
      jobStatus: JobStatus.Requested,
      requestedAt: Date.now()
    })
    await app.cache.initLoadPendingJobsFromDb()
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 180000)
    try {
      await app.controller.recoverClaims()
      expect(app.cache.getPendingJob('interrupted').jobStatus).toBe(
        JobStatus.Error
      )
      expect(horde.submissions).toHaveLength(0)
    } finally {
      clock.mockRestore()
    }
  })

  describe('queueing', () => {
    it('creates one waiting job per requested image', async () => {
      await queueJobs({ numImages: 3 })

      expect(await app.pending.pendingCount()).toBe(3)
      expect(allCached().map((job) => job.jobStatus)).toEqual(
        Array(3).fill(JobStatus.Waiting)
      )
      expect(new Set(allCached().map((job) => job.jobId)).size).toBe(3)
    })

    it('creates jobs for every model and image combination', async () => {
      await queueJobs({ models: ['Deliberate', 'Anything'], numImages: 2 })

      const models = allCached().map((job) => job.models[0])
      expect(models.sort()).toEqual([
        'Anything',
        'Anything',
        'Deliberate',
        'Deliberate'
      ])
    })

    it('ignores a "use all models" setting saved before it was removed', async () => {
      await queueJobs({ useAllModels: true, numImages: 2 })

      expect(allCached()).toHaveLength(2)
      expect(allCached().map((job) => job.models)).toEqual([
        ['Deliberate'],
        ['Deliberate']
      ])
      expect(allCached().every((job) => job.useAllModels === false)).toBe(true)
    })

    it('ignores a blank prompt', async () => {
      const result = await app.pendingUtils.createPendingJob(
        request({ prompt: '   ' })
      )

      expect(result).toEqual([])
      expect(await app.pending.pendingCount()).toBe(0)
    })

    it.each([
      [0, 1],
      [-4, 1],
      [201, 200]
    ])('clamps %i requested images to %i', async (numImages, expected) => {
      const params = request()
      params.numImages = numImages

      await app.pendingUtils.createPendingJob(params)

      expect(await app.pending.pendingCount()).toBe(expected)
    })

    it('reloads waiting jobs from IndexedDB after a page refresh', async () => {
      await queueJobs({ numImages: 2 })
      app.cache.resetPendingCache()
      expect(allCached()).toEqual([])

      await app.cache.initLoadPendingJobsFromDb()

      expect(allCached()).toHaveLength(2)
    })
  })

  describe('submitting to the Horde', () => {
    it('sends a single image request with the expected shape', async () => {
      await submitJob()

      expect(horde.submissions).toHaveLength(1)
      const [{ body, headers }] = horde.submissions

      expect(body.prompt).toContain('a cat in a hat')
      expect(body.models).toEqual(['Deliberate'])
      expect(body.params).toMatchObject({
        n: 1,
        sampler_name: 'k_euler',
        steps: 20,
        width: 512,
        height: 512
      })
      expect(headers['Client-Agent']).toMatch(/^ArtBot/)
      expect(headers.apikey).toBe('0000000000')
    })

    it('uses the saved API key', async () => {
      app.AppSettings.set('apiKey', 'my-key')
      await submitJob()
      expect(horde.submissions[0].headers.apikey).toBe('my-key')
    })

    it('replaces the temporary job id with the Horde job id', async () => {
      await queueJobs()
      const [{ jobId: temporaryId }] = allCached()

      await app.controller.createImageJobs()

      expect(app.cache.getPendingJob(temporaryId)).toBeUndefined()
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Queued,
        wait_time: 30,
        queue_position: 2
      })

      await waitFor(async () => {
        const stored = await app.pending.getPendingJobDetails('horde-1')
        expect(stored.jobStatus).toBe(JobStatus.Queued)
      })
      expect(await app.pending.pendingCount()).toBe(1)
    })

    it('does not let the initial position check overwrite a newer queue row', async () => {
      await queueJobs()
      const [{ id }] = allCached()
      let finish!: (result: unknown) => void
      horde.checkResponse = new Promise((resolve) => {
        finish = resolve
      })
      const sending = app.controller.createImageJobs()
      try {
        await waitFor(() =>
          expect(
            horde.fetch.mock.calls.some(([url]) => url.includes('/check/'))
          ).toBe(true)
        )
        await app.dexie.pending.update(id, {
          jobId: 'replacement',
          jobStatus: JobStatus.Processing
        })
      } finally {
        finish(response(200, { queue_position: 9, wait_time: 50 }))
        await sending
      }
      expect(await app.dexie.pending.get(id)).toMatchObject({
        jobId: 'replacement',
        jobStatus: JobStatus.Processing
      })
      expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
      expect(app.cache.getPendingJob('replacement')).toEqual(
        await app.dexie.pending.get(id)
      )
      expect(horde.submissions).toHaveLength(1)
    })

    it('sends at most two jobs per pass', async () => {
      await queueJobs({ numImages: 3 })

      await app.controller.createImageJobs()

      expect(horde.submissions).toHaveLength(2)
      expect(app.cache.getAllPendingJobs(JobStatus.Waiting)).toHaveLength(1)
    })

    // A long database export holds a read transaction, which blocks the claim.
    // Passes keep running every 1.1 seconds meanwhile.
    it('never claims a job twice while its claim is blocked', async () => {
      await queueJobs({ numImages: 3 })
      const Dexie = require('dexie').default
      const claims = jest.spyOn(app.batches, 'claimPendingJobForSubmission')

      let finishExport!: () => void
      const exportDone = new Promise<void>((resolve) => {
        finishExport = resolve
      })
      const exporting = app.dexie.transaction('r', app.dexie.pending, () =>
        Dexie.waitFor(exportDone)
      )

      const firstPass = app.controller.createImageJobs()
      await waitFor(() => expect(claims).toHaveBeenCalledTimes(1))
      // The cache still says Waiting, so this pass must skip the job that
      // is being claimed and move on to the others.
      const secondPass = app.controller.createImageJobs()

      finishExport()
      await Promise.all([exporting, firstPass, secondPass])

      const claimedIds = claims.mock.calls.map(([id]) => id)
      expect(new Set(claimedIds).size).toBe(claimedIds.length)
      expect(horde.submissions).toHaveLength(3)
    })

    it('stops sending once the concurrency limit is reached', async () => {
      await queueJobs({ numImages: 7 })

      for (let pass = 0; pass < 5; pass++) {
        await app.controller.createImageJobs()
      }

      expect(horde.submissions).toHaveLength(5)
    })

    it('holds the queue when paused', async () => {
      app.AppSettings.set('pauseJobQueue', true)
      await submitJob()
      expect(horde.submissions).toHaveLength(0)
    })

    it('holds the queue when browser storage is full', async () => {
      app.appStore.setStorageQuotaLimit(true)
      await submitJob()
      expect(horde.submissions).toHaveLength(0)
    })
  })

  describe('when a submission fails', () => {
    const onlyJob = () => allCached()[0]

    it('returns a rate limited job to the queue', async () => {
      horde.submitResponses.push(response(429, { message: 'slow down' }))

      await submitJob()

      expect(onlyJob().jobStatus).toBe(JobStatus.Waiting)
    })

    it('fails only waiting siblings in storage and the queue after a rejection', async () => {
      await queueJobs({ numImages: 3, parentJobId: 'group' })
      const [first, sibling, queued] = allCached()
      await app.cache.updatePendingJobV2({
        ...queued,
        jobStatus: JobStatus.Queued
      })
      await queueJobs({ parentJobId: 'other' })
      const unrelated = allCached().find((row) => row.parentJobId === 'other')
      horde.submitResponses.push(response(403, { message: 'forbidden' }))
      await app.imageCache.sendJobToApi(first)

      for (const job of [first, sibling]) {
        const failure = {
          jobStatus: JobStatus.Error,
          errorMessage: 'forbidden'
        }
        expect(app.cache.getPendingJob(job.jobId)).toMatchObject(failure)
        expect(await app.dexie.pending.get(job.id)).toMatchObject(failure)
      }
      for (const job of [queued, unrelated]) {
        expect(app.cache.getPendingJob(job.jobId)).toEqual(
          await app.dexie.pending.get(job.id)
        )
      }
      expect(app.cache.getPendingJob(queued.jobId).jobStatus).toBe(
        JobStatus.Queued
      )
      expect(app.cache.getPendingJob(unrelated.jobId).jobStatus).toBe(
        JobStatus.Waiting
      )
      expect(horde.submissions).toHaveLength(1)
    })

    it.each([
      [400, 'bad params'],
      [401, 'bad key'],
      [403, 'forbidden'],
      [503, 'maintenance']
    ])('marks the job failed on HTTP %i', async (status, message) => {
      horde.submitResponses.push(response(status, { message }))

      await submitJob()

      expect(onlyJob()).toMatchObject({
        jobStatus: JobStatus.Error,
        errorMessage: message
      })
    })

    it('marks the job failed when the network request throws', async () => {
      horde.submitResponses.push(new Error('network down'))

      await submitJob()

      expect(onlyJob().jobStatus).toBe(JobStatus.Error)
    })

    it.each(['headers', 'body'])(
      'releases a stalled POST %s without repeating it',
      async (phase) => {
        await stallRequest('/generate/async', phase, () => submitJob())
        expect(onlyJob()).toMatchObject({
          jobStatus: JobStatus.Error,
          errorMessage: expect.stringContaining('may have accepted')
        })
        await app.controller.createImageJobs()
        expect(horde.submissions).toHaveLength(1)
        await submitJob({ prompt: 'a different image' })
        expect(horde.submissions).toHaveLength(2)
        expect(app.cache.getPendingJob('horde-2').jobStatus).toBe(
          JobStatus.Queued
        )
      }
    )

    it('can send another job after a thrown request', async () => {
      horde.submitResponses.push(new Error('network down'))
      await submitJob({ numImages: 2 })

      expect(horde.submissions).toHaveLength(2)
    })

    it('can send another job after one has malformed params', async () => {
      await queueJobs({ numImages: 2 })
      const [malformed, valid] = allCached()

      // Submission now reads the authoritative record while claiming it.
      await app.dexie.pending.update(malformed.id, {
        post_processing: null
      })
      const result = await app.imageCache.sendJobToApi(malformed)
      expect(result).toMatchObject({
        success: false,
        status: 'UNKNOWN_ERROR'
      })
      expect(app.cache.getPendingJob(malformed.jobId).jobStatus).toBe(
        JobStatus.Error
      )

      await app.imageCache.sendJobToApi(valid)

      expect(horde.submissions).toHaveLength(1)
    })
  })

  describe('polling', () => {
    const poll = () =>
      app.imageCache.checkCurrentJob(app.cache.getPendingJob('horde-1'))

    it('tracks a job that is processing', async () => {
      await submitJob()
      horde.checkResponse = response(200, {
        done: false,
        waiting: 0,
        processing: 1,
        wait_time: 12,
        is_possible: true
      })

      await poll()

      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Processing,
        wait_time: 12
      })
    })

    it('skips unchanged progress and writes only when the queue position changes', async () => {
      await submitJob()
      await poll()
      const revision = app.cache.pendingJobsRevision()
      const update = jest.spyOn(app.dexie.pending, 'update')
      try {
        await poll()
        expect(update).not.toHaveBeenCalled()
        expect(app.cache.pendingJobsRevision()).toBe(revision)
        horde.checkResponse = response(200, {
          waiting: 1,
          processing: 0,
          wait_time: 30,
          queue_position: 1,
          is_possible: true
        })
        await poll()
        expect(update).toHaveBeenCalledTimes(1)
        expect(app.cache.getPendingJob('horde-1').queue_position).toBe(1)
      } finally {
        update.mockRestore()
      }
    })

    it('tracks queue position while waiting', async () => {
      await submitJob()
      horde.checkResponse = response(200, {
        done: false,
        waiting: 1,
        processing: 0,
        wait_time: 99,
        queue_position: 7,
        is_possible: false
      })

      await poll()

      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        jobStatus: JobStatus.Queued,
        queue_position: 7,
        is_possible: false
      })
    })

    it('removes a job the Horde no longer knows about', async () => {
      await submitJob()
      horde.checkResponse = response(404, { message: 'not found' })

      const result = await poll()

      expect(result).toEqual({ success: false, status: 'NOT_FOUND' })
      expect(app.cache.getPendingJob('horde-1')).toBeUndefined()
      await waitFor(async () => {
        expect(await app.pending.pendingCount()).toBe(0)
      })
    })

    it('leaves the job alone when the check is rate limited', async () => {
      await submitJob()
      horde.checkResponse = response(429)

      await poll()

      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(
        JobStatus.Queued
      )
    })

    it('retains a queued job when browser storage is full', async () => {
      await submitJob()
      app.appStore.setStorageQuotaLimit(true)

      expect(await poll()).toEqual({ success: false })
      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(
        JobStatus.Queued
      )
    })
  })

  describe('when an image finishes', () => {
    const poll = () =>
      app.imageCache.checkCurrentJob(app.cache.getPendingJob('horde-1'))

    const makeJobOld = () => {
      const job = app.cache.getPendingJob('horde-1')
      job.timestamp = Date.now() - 120000
      app.cache.updatePendingJobV2(job)
    }

    it('saves the finished image to the gallery table', async () => {
      await submitJob()
      horde.finishJob()

      const result = await poll()

      expect(result).toEqual({
        success: true,
        jobId: 'horde-1',
        newImage: true
      })
      expect(await app.database._getImageDetails('horde-1')).toMatchObject({
        base64String: 'STAMPED',
        thumbnail: 'THUMBNAIL',
        jobStatus: JobStatus.Done,
        prompt: expect.stringContaining('a cat in a hat'),
        seed: '4242',
        kudos: 10,
        hordeImageId: 'horde-image-id',
        worker_name: 'worker-name'
      })
      const card = await app.pending.getPendingJobDetails('horde-1')
      expect(card).toMatchObject({
        jobStatus: JobStatus.Done,
        thumbnail: 'THUMBNAIL',
        hordeRequestId: 'horde-1'
      })
      expect(app.cache.getPendingJob('horde-1')).toEqual(card)
      expect(card).not.toHaveProperty('base64String')
      expect(card).not.toHaveProperty('source_image')
      expect(card).not.toHaveProperty('generations')
      expect(await app.database._getImageDetails('horde-1')).not.toHaveProperty(
        'generations'
      )
    })

    it('rolls back the gallery and companion when the queue card cannot be saved', async () => {
      await submitJob()
      horde.finishJob()
      horde.statusResponse = response(200, {
        kudos: 20,
        generations: [generation({ id: 'one' }), generation({ id: 'two' })]
      })
      const write = jest
        .spyOn(app.dexie.pending, 'put')
        .mockRejectedValueOnce(
          new DOMException('Storage full', 'QuotaExceededError')
        )
      try {
        expect(await poll()).toEqual({ success: false })
      } finally {
        write.mockRestore()
      }
      expect(await app.dexie.completed.count()).toBe(0)
      expect(await app.dexie.images.count()).toBe(0)
      const receipts = app.dexie.settings.where({ name: 'pendingImageCount' })
      expect(await receipts.count()).toBe(0)
      expect(app.appStore.appInfoStore.state.newImageReady).toBe('')
      expect(app.appStore.appInfoStore.state.storageQuotaLimit).toBe(true)
      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(
        JobStatus.Queued
      )
      app.appStore.setStorageQuotaLimit(false)
      await poll()
      expect(await app.dexie.completed.count()).toBe(2)
      expect(await app.dexie.images.count()).toBe(1)
      expect(await receipts.toArray()).toMatchObject([
        { generationId: 'one' },
        { generationId: 'two' }
      ])
      expect(horde.submissions).toHaveLength(1)
    })

    it.each(['removed', 'replaced'])(
      'ignores a download after the job is %s',
      async (action) => {
        const job = await submitJob()
        horde.finishJob()
        const finished = horde.statusResponse
        let release!: () => void
        horde.statusResponse = new Promise((resolve) => {
          release = () => resolve(finished)
        })
        const pending = poll()
        try {
          await waitFor(() =>
            expect(
              horde.fetch.mock.calls.some(([url]) =>
                url.includes('/status/horde-1')
              )
            ).toBe(true)
          )
          if (action === 'removed') await app.dexie.pending.delete(job.id)
          else await app.dexie.pending.update(job.id, { jobId: 'replacement' })
        } finally {
          release()
          await pending
        }
        expect(await app.dexie.completed.count()).toBe(0)
        expect(app.appStore.appInfoStore.state.newImageReady).toBe('')
        expect(app.cache.getPendingJob(job.jobId)).toBeUndefined()
        const row = await app.dexie.pending.get(job.id)
        if (action === 'removed') expect(row).toBeUndefined()
        else expect(row.jobId).toBe('replacement')
      }
    )

    it('keeps a usable second image under the request id if the first download fails', async () => {
      await submitJob()
      horde.finishJob()
      horde.statusResponse = response(200, {
        kudos: 20,
        generations: [generation({ id: 'one' }), generation({ id: 'two' })]
      })
      require('app/_utils/imageUtils').isBase64UrlImage.mockResolvedValueOnce(
        false
      )
      await poll()
      expect(await app.database._getImageDetails('horde-1')).toMatchObject({
        hordeImageId: 'two',
        base64String: 'STAMPED'
      })
      expect(await app.dexie.images.count()).toBe(0)
      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(JobStatus.Done)
    })

    it('retains and saves a finished result after a failed durable write', async () => {
      await submitJob()
      horde.finishJob()
      const write = jest
        .spyOn(app.dexie.completed, 'put')
        .mockRejectedValueOnce(
          new DOMException('Storage full', 'QuotaExceededError')
        )
      expect(await poll()).toEqual({ success: false })
      write.mockRestore()
      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(
        JobStatus.Queued
      )
      expect(await app.dexie.completed.count()).toBe(0)
      app.appStore.setStorageQuotaLimit(false)
      await poll()
      expect(await app.dexie.completed.count()).toBe(1)
      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(JobStatus.Done)
      expect(horde.submissions).toHaveLength(1)
    })

    it('flags that a new image is ready', async () => {
      await submitJob()
      horde.finishJob()

      await poll()

      expect(app.appStore.appInfoStore.state.newImageReady).toBe('horde-1')
    })

    it('does not save an image twice', async () => {
      await submitJob()
      horde.finishJob()
      const job = app.cache.getPendingJob('horde-1')

      const results = await Promise.all([
        app.imageCache.checkCurrentJob({ ...job }),
        app.imageCache.checkCurrentJob({ ...job })
      ])

      expect(results.filter((result) => result.newImage)).toHaveLength(1)
      expect(await app.database.imageCount()).toBe(1)
    })

    it.each([200, 404])(
      'keeps a finished card after an older poll returns HTTP %s',
      async (status) => {
        const job = await submitJob()
        horde.finishJob()
        await poll()
        const card = await app.dexie.pending.get(job.id)
        horde.checkResponse = response(status, { processing: 1, wait_time: 5 })
        await app.imageCache.checkCurrentJob(job)
        expect(await app.dexie.pending.get(job.id)).toEqual(card)
        expect(app.cache.getPendingJob(job.jobId)).toEqual(card)
      }
    )

    it('repairs a missing card from an earlier gallery save without replacing the image', async () => {
      await submitJob()
      await app.database.addCompletedJobToDexie({
        jobId: 'horde-1',
        jobStatus: JobStatus.Done,
        thumbnail: 'OLD PREVIEW',
        base64String: 'ORIGINAL',
        favorited: true
      })
      horde.finishJob()
      expect(await poll()).toEqual({ newImage: false })
      expect(await app.database.imageCount()).toBe(1)
      expect(await app.database._getImageDetails('horde-1')).toMatchObject({
        base64String: 'ORIGINAL'
      })
      expect(app.cache.getPendingJob('horde-1')).toMatchObject({
        thumbnail: 'OLD PREVIEW',
        favorited: true,
        jobStatus: JobStatus.Done
      })
      expect(app.appStore.appInfoStore.state.newImageReady).toBe('')
    })

    // Legacy SDXL comparisons return a primary image and one companion.
    it('keeps only the first two images a job returns', async () => {
      await submitJob()
      horde.finishJob()
      horde.statusResponse = response(200, {
        kudos: 30,
        generations: [
          generation({ id: 'one' }),
          generation({ id: 'two' }),
          generation({ id: 'three' })
        ]
      })

      await poll()

      const saved = await app.database._allCompletedJobs()
      expect(saved.map((image: any) => image.hordeImageId)).toEqual([
        'one',
        'two'
      ])
      expect(saved[0].sdxlCompanionJob).toBe(saved[1].jobId)
      await waitFor(async () => {
        const extras = await app.database.getJobImagesFromDexie('horde-1')
        expect(extras.map((image: any) => image.type)).toEqual(['ab-test'])
      })
    })

    it.each([
      ['a faulted job', { faulted: true }],
      ['a censored image', { generations: [generation({ censored: true })] }]
    ])('fails %s once it is over a minute old', async (_name, body) => {
      await submitJob()
      makeJobOld()
      horde.finishJob()
      horde.statusResponse = response(200, body)

      await poll()

      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(JobStatus.Error)
      expect(await app.database.imageCount()).toBe(0)
    })

    it.each([
      ['a faulted job', { faulted: true }],
      ['a censored image', { generations: [generation({ censored: true })] }]
    ])('gives %s a minute before failing it', async (_name, body) => {
      await submitJob()
      horde.finishJob()
      horde.statusResponse = response(200, body)

      await poll()

      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(
        JobStatus.Queued
      )
    })

    it('does not save anything when the status call is rate limited', async () => {
      await submitJob()
      horde.finishJob()
      horde.statusResponse = response(429)

      expect(await poll()).toEqual({ newImage: false })
      expect(await app.database.imageCount()).toBe(0)
      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(
        JobStatus.Queued
      )
    })

    it.each([
      ['/check/', 'headers'],
      ['/check/', 'body'],
      ['/status/', 'headers'],
      ['/status/', 'body'],
      ['r2.example.com', 'headers'],
      ['r2.example.com', 'body']
    ])(
      'recovers a stalled single-image %s %s without resubmitting',
      async (endpoint, phase) => {
        await submitJob()
        horde.finishJob()
        await stallRequest(endpoint, phase, poll)
        expect(await app.database.imageCount()).toBe(0)
        const realNow = Date.now.bind(Date)
        const later = jest
          .spyOn(Date, 'now')
          .mockImplementation(() => realNow() + 7000)
        try {
          expect(await poll()).toMatchObject({ success: true, newImage: true })
        } finally {
          later.mockRestore()
        }
        expect(horde.submissions).toHaveLength(1)
        expect(await app.database.imageCount()).toBe(1)
      }
    )

    // A finished image that won't download is usually a network blip.
    // Failing it would make the user pay for the image again.
    it('keeps a finished job whose image fails to download, then saves it', async () => {
      await submitJob()
      horde.finishJob()
      mockImages.isValid = false

      expect(await poll()).toEqual({
        success: false,
        status: 'IMAGE_DOWNLOAD_RETRY'
      })
      expect(app.cache.getPendingJob('horde-1').jobStatus).not.toBe(
        JobStatus.Error
      )

      mockImages.isValid = true
      app.dexie.close()
      jest.resetModules()
      app = load()
      stubBrowserImageHelpers()
      await app.cache.initLoadPendingJobsFromDb()
      const retry = app.cache.getPendingJob('horde-1').singleDownloadRetry
      expect(retry.retryAt - retry.firstFailureAt).toBe(6500)
      horde.fetch.mockClear()
      horde.checkResponse = response(404)
      horde.statusResponse = response(404)
      expect((await poll()).status).toBe('IMAGE_DOWNLOAD_RETRY')
      expect(horde.fetch).not.toHaveBeenCalled()
      const clock = jest.spyOn(Date, 'now').mockReturnValue(retry.retryAt)
      try {
        expect(await poll()).toMatchObject({ success: true, newImage: true })
      } finally {
        clock.mockRestore()
      }
      expect(horde.fetch.mock.calls.map(([url]) => url)).toEqual([
        generation().img
      ])
      expect(horde.submissions).toHaveLength(1)
      expect(await app.database._getImageDetails('horde-1')).not.toHaveProperty(
        'singleDownloadRetry'
      )
      expect(app.cache.getPendingJob('horde-1')).not.toHaveProperty(
        'singleDownloadRetry'
      )
    })

    it('keeps the download URL after a late 404 from another tab', async () => {
      const stale = await submitJob()
      horde.finishJob()
      const original = horde.fetch.getMockImplementation()!
      horde.fetch.mockImplementation(async (url, options) =>
        url === generation().img ? response(503) : original(url, options)
      )
      expect((await poll()).status).toBe('IMAGE_DOWNLOAD_RETRY')
      expect(
        require('app/_utils/helperUtils').blobToBase64
      ).not.toHaveBeenCalled()

      horde.checkResponse = response(404)
      expect((await app.imageCache.checkCurrentJob(stale)).status).toBe(
        'NOT_FOUND'
      )
      const row = await app.dexie.pending.get(stale.id)
      expect(row.singleDownloadRetry.source.generations[0].img).toBe(
        generation().img
      )
      expect(horde.submissions).toHaveLength(1)
    })

    it('fails a job whose image still cannot be downloaded after two minutes', async () => {
      await submitJob()
      horde.finishJob()
      mockImages.isValid = false
      expect((await poll()).status).toBe('IMAGE_DOWNLOAD_RETRY')

      app.dexie.close()
      jest.resetModules()
      app = load()
      stubBrowserImageHelpers()
      await app.cache.initLoadPendingJobsFromDb()
      const realNow = Date.now.bind(Date)
      const later = jest
        .spyOn(Date, 'now')
        .mockImplementation(() => realNow() + 2 * 60 * 1000 + 1000)
      try {
        expect(await poll()).toEqual({
          success: false,
          status: 'INVALID_IMAGE_FROM_API'
        })
      } finally {
        later.mockRestore()
      }
      expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(JobStatus.Error)
    })

    // Metadata is a nice-to-have. The user has already spent kudos on the image.
    describe('when the prompt cannot be written into the image', () => {
      const imageUtils = () => require('app/_utils/imageUtils')

      it.each([
        [
          'the image cannot be read as a blob',
          () => jest.spyOn(imageUtils(), 'base64toBlob').mockResolvedValue(null)
        ],
        [
          'writing the metadata throws',
          () =>
            jest.spyOn(imageUtils(), 'base64toBlob').mockResolvedValue({
              addOrUpdateExifData: async () => {
                throw new TypeError('no EXIF data')
              }
            })
        ]
      ])('saves the original image when %s', async (_name, breakStamping) => {
        await submitJob()
        horde.finishJob()
        breakStamping()

        const result = await poll()

        expect(result).toEqual({
          success: true,
          jobId: 'horde-1',
          newImage: true
        })
        expect(await app.database._getImageDetails('horde-1')).toMatchObject({
          base64String: 'RAW',
          jobStatus: JobStatus.Done
        })
        expect(app.cache.getPendingJob('horde-1').jobStatus).toBe(
          JobStatus.Done
        )
      })
    })
  })
})
