/**
 * Exercises the query layer against a real IndexedDB implementation.
 */
import 'fake-indexeddb/auto'
import { JobStatus } from '_types'
import { db } from 'app/_db/dexie'
import { SourceProcessing } from './promptUtils'
import {
  _allCompletedJobs,
  _getImageDetails,
  addCompletedJobToDexie,
  addImageToDexie,
  addPendingJobToDexie,
  allPendingJobs,
  bulkDeleteImages,
  claimPendingJobForSubmission,
  failStaleRequestedJobs,
  countCompletedJobs,
  countFilterCompleted,
  deleteAllPendingErrors,
  deleteAllPendingJobs,
  deleteCompletedImage,
  deleteCompletedImageById,
  deleteDoneFromPending,
  deleteImageFromDexie,
  deleteInvalidPendingJobs,
  deletePendingJobFromDb,
  deleteQueuedFromPending,
  deleteStalePending,
  fetchCompletedJobs,
  fetchCompletedJobsById,
  fetchFirstCompletedJob,
  fetchGalleryPage,
  fetchRelatedImages,
  filterCompletedByModel,
  filterCompletedJobs,
  getDefaultPrompt,
  getImageDetails,
  getJobImagesFromDexie,
  getNextImageDetails,
  getParentJobDetails,
  getPendingJobDetails,
  getPrevImageDetails,
  getPrompts,
  imageCount,
  pendingCount,
  saveBatchImageAndCard,
  selectedGalleryImages,
  setDefaultPrompt,
  updateAllPendingJobs,
  updateCompletedJob,
  updateCompletedJobByJobId
} from './db'

const completedRows = [
  {
    jobId: 'a',
    parentJobId: 'parent-1',
    timestamp: 100,
    model: 'legacy_model',
    favorited: true
  },
  {
    jobId: 'b',
    parentJobId: 'parent-1',
    timestamp: 200,
    models: ['Deliberate'],
    img2img: true,
    upscaled: true
  },
  {
    jobId: 'c',
    parentJobId: 'parent-2',
    timestamp: 300,
    models: ['Deliberate'],
    source_processing: SourceProcessing.InPainting,
    favorited: true
  },
  {
    jobId: 'd',
    timestamp: 400,
    models: ['Other'],
    source_processing: SourceProcessing.Prompt,
    favorited: false
  }
]

const jobIds = (rows: Array<{ jobId: string }> = []) =>
  rows.map((row) => row.jobId)

const seedCompleted = async () => {
  for (const row of completedRows) {
    await addCompletedJobToDexie(row)
  }
}

const seedPending = async (statuses: Array<JobStatus | undefined>) => {
  await db.pending.bulkAdd(
    statuses.map((jobStatus, index) => ({
      jobId: `job-${index}`,
      timestamp: index,
      jobStatus
    }))
  )
}

const remainingPendingStatuses = async () =>
  (await db.pending.toArray()).map((job: any) => job.jobStatus)

beforeEach(async () => {
  await Promise.all(db.tables.map((table) => table.clear()))
})

afterAll(() => {
  db.close()
})

describe('completed images', () => {
  beforeEach(seedCompleted)

  it('shares image reads for a second without expiring a newer read after an edit', async () => {
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask']
    })
    try {
      const first = getImageDetails('a')
      expect(getImageDetails('a')).toBe(first)
      await expect(first).resolves.toMatchObject({ jobId: 'a' })
      jest.advanceTimersByTime(500)
      getImageDetails.delete('a')
      const second = getImageDetails('a')
      expect(second).not.toBe(first)
      await second
      jest.advanceTimersByTime(500)
      expect(getImageDetails('a')).toBe(second)
      jest.advanceTimersByTime(500)
      const third = getImageDetails('a')
      expect(third).not.toBe(second)
      await third
    } finally {
      getImageDetails.delete('a')
      jest.useRealTimers()
    }
  })

  it('allows an immediate retry after a failed image read', async () => {
    const where = jest
      .spyOn(db.completed, 'where')
      .mockImplementationOnce(() => {
        throw new Error('Read interrupted')
      })
    try {
      await expect(getImageDetails('b')).rejects.toThrow('Read interrupted')
      await expect(getImageDetails('b')).resolves.toMatchObject({ jobId: 'b' })
    } finally {
      where.mockRestore()
      getImageDetails.delete('b')
    }
  })

  it('saves one completed record when two tabs finish the same job', async () => {
    await Promise.all([
      addCompletedJobToDexie({ jobId: 'shared-result', prompt: 'one result' }),
      addCompletedJobToDexie({ jobId: 'shared-result', prompt: 'one result' })
    ])
    expect(
      await db.completed.where('jobId').equals('shared-result').count()
    ).toBe(1)
  })

  it('counts and lists all images', async () => {
    expect(await countCompletedJobs()).toBe(4)
    expect(await imageCount()).toBe(4)
    expect(jobIds(await _allCompletedJobs())).toEqual(['a', 'b', 'c', 'd'])
  })

  it('finds the first image the user ever made', async () => {
    expect((await fetchFirstCompletedJob()).jobId).toBe('a')
  })

  it('pages newest first by default', async () => {
    expect(jobIds(await fetchCompletedJobs({ limit: 2 }))).toEqual(['d', 'c'])
    expect(jobIds(await fetchCompletedJobs({ limit: 2, offset: 2 }))).toEqual([
      'b',
      'a'
    ])
  })

  it('pages oldest first when asked', async () => {
    expect(jobIds(await fetchCompletedJobs({ limit: 3, sort: 'old' }))).toEqual(
      ['a', 'b', 'c']
    )
  })

  it('fetches a set of images by job id', async () => {
    const ids: any = ['a', 'd']
    expect(jobIds(await fetchCompletedJobsById(ids)).sort()).toEqual(ids)
  })

  it('returns related images in either direction', async () => {
    expect(jobIds(await fetchRelatedImages('parent-1', 10, 'normal'))).toEqual([
      'a',
      'b'
    ])
    expect(jobIds(await fetchRelatedImages('parent-1'))).toEqual(['b', 'a'])
  })

  it('treats a related image limit of 0 as unlimited', async () => {
    expect(await fetchRelatedImages('parent-1', 0)).toHaveLength(2)
  })

  it('gets parent details, or an empty object if there are none', async () => {
    expect((await getParentJobDetails('parent-2')).jobId).toBe('c')
    expect(await getParentJobDetails('missing')).toEqual({})
  })

  it('navigates between images by timestamp', async () => {
    expect((await getNextImageDetails(200)).jobId).toBe('c')
    expect((await getPrevImageDetails(200)).jobId).toBe('a')
    expect(await getNextImageDetails(400)).toBeUndefined()
  })

  it('updates a single image by job id', async () => {
    await updateCompletedJobByJobId('a', { favorited: false })
    expect((await _getImageDetails('a')).favorited).toBe(false)
    expect((await _getImageDetails('b')).favorited).toBeUndefined()
  })

  it('ignores an update with no job id', async () => {
    await updateCompletedJobByJobId('', { favorited: false })
    expect((await _getImageDetails('a')).favorited).toBe(true)
  })

  it('deletes by job id', async () => {
    await deleteCompletedImage('a')
    expect(jobIds(await _allCompletedJobs())).toEqual(['b', 'c', 'd'])
  })

  it('deletes by table id', async () => {
    const { id } = await _getImageDetails('b')
    await deleteCompletedImageById(id)
    expect(await _getImageDetails('b')).toBeUndefined()
  })

  it('bulk deletes by table id', async () => {
    const ids: any = [
      (await _getImageDetails('a')).id,
      (await _getImageDetails('c')).id
    ]
    await bulkDeleteImages(ids)
    expect(jobIds(await _allCompletedJobs())).toEqual(['b', 'd'])
  })
})

describe('gallery previews', () => {
  const query = {
    filterType: 'all',
    model: '',
    limit: 50,
    offset: 0,
    sort: 'new'
  }
  const image = {
    jobId: 'preview',
    timestamp: 10,
    prompt: 'first',
    thumbnail: 'thumb',
    base64String: 'original',
    source_image: 'private',
    source_mask: 'mask',
    canvasData: { large: true },
    favorited: true
  }

  it('seeds only preview fields from committed single and batch generations', async () => {
    await addCompletedJobToDexie(image)
    const request = { jobId: 'owner', jobStatus: JobStatus.Processing }
    const id = await db.pending.add(request)
    await saveBatchImageAndCard(
      { id, jobId: request.jobId },
      {
        ...image,
        jobId: 'batch',
        timestamp: 11
      }
    )
    const reads = jest.spyOn(db.completed, 'bulkGet')
    try {
      const page = await fetchGalleryPage(query)
      expect(jobIds(page.images)).toEqual(['batch', 'preview'])
      expect(reads).not.toHaveBeenCalled()
      expect(page.images[0].preview).toBe('thumb')
      expect(JSON.stringify(page.images)).not.toMatch(
        /original|private|mask|canvasData/
      )
    } finally {
      reads.mockRestore()
    }
  })

  it('fetches only uncached records and drops edits, deletes and replaced IDs', async () => {
    const a = await db.completed.add({ ...image })
    const b = await db.completed.add({
      ...image,
      timestamp: 11,
      jobId: 'other'
    })
    const reads = jest.spyOn(db.completed, 'bulkGet')
    try {
      const cold = await fetchGalleryPage({ ...query, limit: 1 })
      expect(jobIds(cold.images)).toEqual(['other'])
      expect(cold.totalImages).toBe(2)
      expect(reads).not.toHaveBeenCalled()
      expect(jobIds((await fetchGalleryPage(query)).images)).toEqual([
        'other',
        'preview'
      ])
      expect(reads).toHaveBeenLastCalledWith([a])
      await fetchGalleryPage({ ...query, sort: 'old' })
      expect(reads).toHaveBeenCalledTimes(1)
      await db.completed.update(a, { thumbnail: 'updated', favorited: false })
      expect((await fetchGalleryPage(query)).images[1]).toMatchObject({
        preview: 'updated',
        favorited: false
      })
      expect(reads).toHaveBeenCalledTimes(2)
      expect(reads).toHaveBeenLastCalledWith([a])
      await db.completed.delete(b)
      await db.completed.add({
        ...image,
        id: b,
        timestamp: 12,
        jobId: 'replacement'
      })
      expect(jobIds((await fetchGalleryPage(query)).images)).toEqual([
        'replacement',
        'preview'
      ])
    } finally {
      reads.mockRestore()
    }
  })

  it('uses previews from the filter scan, then fetches ZIP originals one at a time', async () => {
    const a = await db.completed.add({ ...image })
    const b = await db.completed.add({
      ...image,
      jobId: 'second',
      timestamp: 11
    })
    const read = jest.fn((row) => row)
    db.completed.hook('reading', read)
    try {
      const page = await fetchGalleryPage({ ...query, filterType: 'favorited' })
      expect(page.images.map((tile) => tile.preview)).toEqual([
        'thumb',
        'thumb'
      ])
      await fetchGalleryPage(query)
      expect(read).toHaveBeenCalledTimes(2)
      const selected = selectedGalleryImages([b, a])
      expect((await selected.next()).value).toMatchObject({
        jobId: 'second',
        base64String: 'original'
      })
      expect(read).toHaveBeenCalledTimes(3)
      expect((await selected.next()).value).toMatchObject({
        jobId: 'preview',
        source_mask: 'mask'
      })
      expect(read).toHaveBeenCalledTimes(4)
    } finally {
      db.completed.hook('reading').unsubscribe(read)
    }
  })
})

describe('gallery filters', () => {
  beforeEach(seedCompleted)

  it('shares the first scan and only reads visible rows on subsequent filters', async () => {
    // Start with a cold index, independent of previous gallery queries.
    db.close()
    await db.open()
    const read = jest.fn((row) => row)
    db.completed.hook('reading', read)
    try {
      await Promise.all([
        countFilterCompleted(),
        countFilterCompleted({ filterType: 'img2img' })
      ])
      expect(read).toHaveBeenCalledTimes(4)
      read.mockClear()
      const page = await fetchGalleryPage({
        filterType: 'model',
        model: 'Deliberate',
        sort: 'new',
        limit: 1,
        offset: 1
      })
      expect(page.totalImages).toBe(2)
      expect(jobIds(page.images)).toEqual(['b'])
      expect(await countFilterCompleted({ filterType: 'upscaled' })).toBe(1)
      expect(read).toHaveBeenCalledTimes(1)
    } finally {
      db.completed.hook('reading').unsubscribe(read)
    }
  })

  it('matches native timestamp ordering without a second key scan', async () => {
    await db.completed.bulkAdd([
      { jobId: 'missing', favorited: true },
      { jobId: 'invalid', favorited: true, timestamp: NaN },
      { jobId: 'early', favorited: true, timestamp: 0 },
      { jobId: 'tie', favorited: true, timestamp: 100 },
      { jobId: 'date', favorited: true, timestamp: new Date(100) },
      { jobId: 'string', favorited: true, timestamp: '100' }
    ])
    const expected = await db.completed
      .orderBy('timestamp')
      .filter((row: { favorited: boolean }) => row.favorited)
      .toArray()
    const orderBy = jest.spyOn(db.completed, 'orderBy')
    try {
      expect(jobIds(await filterCompletedJobs({ sort: 'old' }))).toEqual(
        jobIds(expected)
      )
      expect(orderBy).not.toHaveBeenCalled()
    } finally {
      orderBy.mockRestore()
    }
  })

  it('discards the index on close even if a restored library reuses the same keys', async () => {
    const { id } = await _getImageDetails('a')
    expect(await countFilterCompleted()).toBe(2)
    db.close()
    await db.open()
    // A native restore does not emit Dexie change events.
    const transaction = db.backendDB().transaction('completed', 'readwrite')
    transaction.objectStore('completed').put({
      id,
      jobId: 'restored',
      timestamp: 100,
      favorited: false
    })
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
    })
    expect(jobIds(await filterCompletedJobs())).toEqual(['c'])
  })

  it('tracks only committed changes, including equal timestamps and replacements', async () => {
    const { id } = await _getImageDetails('d')
    expect(await countFilterCompleted()).toBe(2)
    await updateCompletedJob(id, { favorited: true })
    const added = await db.completed.add({
      jobId: 'e',
      timestamp: 400,
      favorited: true
    })
    const reads = jest.spyOn(db.completed, 'bulkGet')
    try {
      expect(await countFilterCompleted()).toBe(4)
      expect(reads).toHaveBeenCalledWith([id, added])
    } finally {
      reads.mockRestore()
    }
    expect(jobIds(await filterCompletedJobs())).toEqual(['e', 'd', 'c', 'a'])
    await expect(
      db.transaction('rw', db.completed, async () => {
        await db.completed.delete(added)
        throw new Error('abort')
      })
    ).rejects.toThrow('abort')
    expect(await countFilterCompleted()).toBe(4)
    await db.completed.bulkDelete([id, added])
    expect(jobIds(await filterCompletedJobs())).toEqual(['c', 'a'])
    await db.completed.clear()
    await db.completed.add({
      id,
      jobId: 'replaced',
      timestamp: 1,
      favorited: true
    })
    expect(jobIds(await filterCompletedJobs())).toEqual(['replaced'])
  })

  it.each([
    ['favorited', ['a', 'c']],
    ['unfavorited', ['b', 'd']],
    ['img2img', ['b']],
    ['inpainting', ['c']],
    ['text2img', ['a', 'd']]
  ])('counts and lists %s images', async (filterType, expected) => {
    expect(await countFilterCompleted({ filterType })).toBe(expected.length)

    const rows = await filterCompletedJobs({ filterType, sort: 'old' })
    expect(jobIds(rows)).toEqual(expected)
  })

  it('counts and pages matches in timestamp order, including legacy masks', async () => {
    await db.completed.add({
      jobId: 'legacy',
      timestamp: 500,
      source_mask: 'mask'
    })
    const page = { offset: 0, limit: 1, sort: 'new', model: '' }
    const filterType = 'inpainting'
    const first = await fetchGalleryPage({ ...page, filterType })
    expect(first.totalImages).toBe(2)
    expect(jobIds(first.images)).toEqual(['legacy'])
    const next = await fetchGalleryPage({ ...page, filterType, offset: 1 })
    expect(next.totalImages).toBe(2)
    expect(jobIds(next.images)).toEqual(['c'])
    expect(await countFilterCompleted({ filterType })).toBe(2)
  })

  it.each([
    ['all', 4, 'b'],
    ['favorited', 2, 'c'],
    ['model', 2, 'c'],
    ['upscaled', 1, undefined]
  ] as const)(
    'returns the total even beyond the last %s page',
    async (filterType, total, second) => {
      const page = await fetchGalleryPage({
        offset: 1,
        limit: 1,
        model: 'Deliberate',
        sort: 'old',
        filterType
      })
      expect(page.totalImages).toBe(total)
      expect(jobIds(page.images)).toEqual(second ? [second] : [])
    }
  )

  it('counts only upscaled images for the upscaled filter', async () => {
    const filterType = 'upscaled'
    expect(await countFilterCompleted({ filterType })).toBe(1)
    expect(jobIds(await filterCompletedJobs({ filterType }))).toEqual(['b'])
  })

  it.each([
    ['Deliberate', ['b', 'c']],
    ['legacy_model', ['a']],
    ['Nope', []]
  ])(
    'filters by model %s across both field shapes',
    async (model, expected) => {
      expect(await filterCompletedByModel(model)).toBe(expected.length)
      expect(await countFilterCompleted({ filterType: 'model', model })).toBe(
        expected.length
      )
      expect(
        jobIds(
          await filterCompletedJobs({ filterType: 'model', model, sort: 'old' })
        )
      ).toEqual(expected)
    }
  )

  it('pages filtered results newest first', async () => {
    const rows = await filterCompletedJobs({
      filterType: 'favorited',
      limit: 1,
      offset: 1
    })

    expect(jobIds(rows)).toEqual(['a'])
  })
})

describe('pending jobs', () => {
  it('records when a job was claimed', async () => {
    const id = await db.pending.add({
      jobId: 'job',
      jobStatus: JobStatus.Waiting
    })
    const before = Date.now()

    await claimPendingJobForSubmission(id, 'job')

    expect((await db.pending.get(id)).requestedAt).toBeGreaterThanOrEqual(
      before
    )
  })

  // A reload or closed tab can leave a job "Requested". Nothing sends or
  // polls it again, so it would sit there for good.
  it('marks abandoned claims as failed, and only those', async () => {
    const minutesAgo = (minutes: number) => Date.now() - minutes * 60 * 1000
    const [abandoned, fromOldVersion, inProgress, queued] =
      await db.pending.bulkAdd(
        [
          {
            jobId: 'a',
            jobStatus: JobStatus.Requested,
            requestedAt: minutesAgo(5)
          },
          // Older versions didn't record a claim time.
          { jobId: 'b', jobStatus: JobStatus.Requested },
          // Another tab is sending this one right now.
          {
            jobId: 'c',
            jobStatus: JobStatus.Requested,
            requestedAt: minutesAgo(0.5)
          },
          { jobId: 'd', jobStatus: JobStatus.Queued }
        ],
        { allKeys: true }
      )

    expect(await failStaleRequestedJobs()).toBe(2)

    for (const id of [abandoned, fromOldVersion]) {
      expect(await db.pending.get(id)).toMatchObject({
        jobStatus: JobStatus.Error,
        errorMessage: expect.stringContaining("couldn't confirm")
      })
    }
    expect((await db.pending.get(inProgress)).jobStatus).toBe(
      JobStatus.Requested
    )
    expect((await db.pending.get(queued)).jobStatus).toBe(JobStatus.Queued)
  })

  it('lets only one tab claim a waiting job and rejects stale job ids', async () => {
    const id = await db.pending.add({
      jobId: 'shared-job',
      jobStatus: JobStatus.Waiting
    })
    expect(await claimPendingJobForSubmission(id, 'old-job')).toBeNull()
    const claims = await Promise.all([
      claimPendingJobForSubmission(id, 'shared-job'),
      claimPendingJobForSubmission(id, 'shared-job')
    ])
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect((await db.pending.get(id)).jobStatus).toBe(JobStatus.Requested)
  })
  it('adds a new job without carrying over its table id', async () => {
    await addPendingJobToDexie({ id: 999, jobId: 'new' } as any)

    const stored = await getPendingJobDetails('new')
    expect(stored.id).not.toBe(999)
    expect(await pendingCount()).toBe(1)
  })

  it('replaces an existing job', async () => {
    const id = await addPendingJobToDexie({
      jobId: 'same',
      prompt: 'first'
    } as any)

    await addPendingJobToDexie({ id, jobId: 'same', prompt: 'second' } as any)

    expect(await pendingCount()).toBe(1)
    expect((await getPendingJobDetails('same')).prompt).toBe('second')
  })

  it('lists all jobs in insertion order', async () => {
    await seedPending([JobStatus.Waiting, JobStatus.Queued])
    expect(jobIds(await allPendingJobs())).toEqual(['job-0', 'job-1'])
  })

  it('filters jobs by status', async () => {
    await seedPending([JobStatus.Waiting, JobStatus.Queued])
    expect(jobIds(await allPendingJobs(JobStatus.Queued))).toEqual(['job-1'])
  })

  it.each([
    ['done', deleteDoneFromPending, JobStatus.Done],
    ['queued', deleteQueuedFromPending, JobStatus.Queued]
  ])('deletes only %s jobs', async (_name, deleteJobs, status) => {
    await seedPending([status, JobStatus.Processing])

    await deleteJobs()

    expect(await remainingPendingStatuses()).toEqual([JobStatus.Processing])
  })

  it('checks a populated queue without reading valid card bodies', async () => {
    await seedPending(Array(40).fill(JobStatus.Done))
    const read = jest.fn((row) => row)
    db.pending.hook('reading', read)
    try {
      await deleteInvalidPendingJobs()
      expect(read).not.toHaveBeenCalled()
      await db.pending.bulkAdd([
        { jobId: 'empty', jobStatus: '' },
        { jobId: 'missing' }
      ])
      await deleteInvalidPendingJobs()
      expect(await pendingCount()).toBe(40)
      expect(read.mock.calls.every(([row]) => !row.jobStatus)).toBe(true)
    } finally {
      db.pending.hook('reading').unsubscribe(read)
    }
  })

  it('deletes jobs that have no status', async () => {
    await seedPending([undefined, JobStatus.Queued])
    await deleteInvalidPendingJobs()
    expect(await remainingPendingStatuses()).toEqual([JobStatus.Queued])
  })

  it('removes stale jobs that have no status', async () => {
    await seedPending([undefined, JobStatus.Waiting])
    await deleteStalePending()
    expect(await remainingPendingStatuses()).toEqual([JobStatus.Waiting])
  })

  it('cancels queued and waiting jobs but leaves processing ones', async () => {
    await seedPending([
      JobStatus.Queued,
      JobStatus.Waiting,
      JobStatus.Processing
    ])

    await deleteAllPendingJobs()

    expect(await remainingPendingStatuses()).toEqual([JobStatus.Processing])
  })

  it('clears only errored jobs', async () => {
    await seedPending([JobStatus.Error, JobStatus.Waiting])
    await deleteAllPendingErrors()
    expect(await remainingPendingStatuses()).toEqual([JobStatus.Waiting])
  })

  it('deletes one job by job id', async () => {
    await seedPending([JobStatus.Waiting, JobStatus.Waiting])
    await deletePendingJobFromDb('job-0')
    expect(jobIds(await allPendingJobs())).toEqual(['job-1'])
  })

  it('applies a parent update only to waiting siblings', async () => {
    await db.pending.bulkAdd([
      { jobId: 'w', parentJobId: 'p', jobStatus: JobStatus.Waiting },
      { jobId: 'q', parentJobId: 'p', jobStatus: JobStatus.Queued },
      { jobId: 'x', parentJobId: 'other', jobStatus: JobStatus.Waiting }
    ])

    await updateAllPendingJobs('p', { errorMessage: 'nope' })

    expect((await getPendingJobDetails('w')).errorMessage).toBe('nope')
    expect((await getPendingJobDetails('q')).errorMessage).toBeUndefined()
    expect((await getPendingJobDetails('x')).errorMessage).toBeUndefined()
  })
})

describe('extra image storage', () => {
  it('stores, reads and deletes images for a job', async () => {
    await addImageToDexie({
      base64String: 'abc',
      hordeImageId: 'h1',
      jobId: 'job',
      type: 'ab-test'
    })

    const [image] = await getJobImagesFromDexie('job')
    expect(image).toMatchObject({
      base64String: 'abc',
      hordeImageId: 'h1',
      type: 'ab-test'
    })

    await deleteImageFromDexie('job')
    expect(await getJobImagesFromDexie('job')).toEqual([])
  })
})

describe('prompts', () => {
  it('creates a default prompt, then updates the same row', async () => {
    await setDefaultPrompt('first')
    await setDefaultPrompt('second')

    const defaults = await getDefaultPrompt()
    expect(defaults).toHaveLength(1)
    expect(defaults[0].prompt).toBe('second')
  })

  it('filters by one or two prompt types, newest first', async () => {
    await db.prompts.bulkAdd([
      { prompt: 'one', promptType: 'prompt', timestamp: 1 },
      { prompt: 'two', promptType: 'negative', timestamp: 2 },
      { prompt: 'three', promptType: 'other', timestamp: 3 }
    ])

    const single = await getPrompts('prompt')
    expect(single.map((row: any) => row.prompt)).toEqual(['one'])

    const both = await getPrompts('prompt', 'negative')
    expect(both.map((row: any) => row.prompt)).toEqual(['two', 'one'])
  })
})

it('propagates a failed completed-image commit so the job can be retried', async () => {
  const failure = new DOMException('Storage full', 'QuotaExceededError')
  const write = jest.spyOn(db.completed, 'put').mockRejectedValueOnce(failure)
  try {
    await expect(
      addCompletedJobToDexie({ jobId: 'not-saved' })
    ).rejects.toMatchObject({ name: 'QuotaExceededError' })
    expect(await db.completed.where('jobId').equals('not-saved').count()).toBe(
      0
    )
  } finally {
    write.mockRestore()
  }
})

it('returns undefined when a completed-image primary key is absent', async () => {
  await expect(db.completed.get(999999)).resolves.toBeUndefined()
})
