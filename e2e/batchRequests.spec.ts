/**
 * Batched AI Horde requests (params.n > 1) through the real UI, against a
 * stateful fake Horde that finishes each request's images on command.
 */
import { expect, Page, test } from '@playwright/test'
import { createTestImage, disableBatching, mockBackend, MODEL } from './helpers'

// A retry would hide duplicate submissions or lost images.
test.describe.configure({ retries: 0 })

const CORS = { 'access-control-allow-origin': '*' }

interface FakeRequest {
  n: number
  finished: number
  cancelled: boolean
}

const createHorde = (waitTime = 10) => {
  const requests = new Map<string, FakeRequest>()
  const submissions: any[] = []
  const deletes: string[] = []

  const generations = (id: string, request: FakeRequest) =>
    Array.from({ length: request.finished }, (_, index) => ({
      id: `${id}-img-${index}`,
      img: `https://r2.example.test/${id}-${index}.webp`,
      seed: String(5000 + index),
      model: MODEL,
      censored: false,
      state: 'ok',
      worker_id: 'worker',
      worker_name: 'worker'
    }))

  const status = (request: FakeRequest) => {
    const done = request.cancelled || request.finished >= request.n
    return {
      done,
      faulted: false,
      finished: request.finished,
      processing: done ? 0 : 1,
      waiting: done ? 0 : Math.max(0, request.n - request.finished - 1),
      restarted: 0,
      wait_time: done ? 0 : waitTime,
      queue_position: 0,
      is_possible: true,
      kudos: request.n * 5,
      shared: false
    }
  }

  return {
    requests,
    submissions,
    deletes,
    finish(id: string, count: number) {
      const request = requests.get(id)!
      request.finished = Math.min(request.n, request.finished + count)
    },
    finishAll() {
      for (const request of requests.values()) request.finished = request.n
    },
    async install(page: Page) {
      const imageBytes = await createTestImage()
      await mockBackend(page)
      await page.route(/aihorde\.net\/api\/v2\/generate\/async/, (route) => {
        if (route.request().method() !== 'POST') return route.fallback()
        const body = route.request().postDataJSON()
        submissions.push(body)
        const id = `batch-${submissions.length}`
        requests.set(id, { n: body.params.n, finished: 0, cancelled: false })
        return route.fulfill({
          status: 202,
          headers: CORS,
          json: { id, kudos: body.params.n * 5 }
        })
      })
      await page.route(/aihorde\.net\/api\/v2\/generate\/check\//, (route) => {
        const id = new URL(route.request().url()).pathname.split('/').pop()!
        const request = requests.get(id)
        if (!request) return route.fulfill({ status: 404, json: {} })
        return route.fulfill({ headers: CORS, json: status(request) })
      })
      await page.route(/aihorde\.net\/api\/v2\/generate\/status\//, (route) => {
        const id = new URL(route.request().url()).pathname.split('/').pop()!
        const request = requests.get(id)
        if (!request) return route.fulfill({ status: 404, json: {} })
        if (route.request().method() === 'DELETE') {
          deletes.push(id)
          request.cancelled = true
        }
        return route.fulfill({
          headers: CORS,
          json: {
            ...status(request),
            generations: generations(id, request)
          }
        })
      })
      await page.route('https://r2.example.test/**', (route) =>
        route.fulfill({
          status: 200,
          headers: CORS,
          contentType: 'image/webp',
          body: imageBytes
        })
      )
    }
  }
}

const db = async (page: Page, script: string) => {
  // On reload the document can finish loading before IndexedDB is mounted.
  await page.waitForFunction(() => !!(window as any)._artbotDb?.completed)
  return page.evaluate(
    (source) =>
      new Function('db', `return (async () => { ${source} })()`)(
        (window as any)._artbotDb
      ),
    script
  )
}

const completedIds = (page: Page) =>
  db(
    page,
    'return (await db.completed.toArray()).map((row) => row.jobId).sort()'
  ) as Promise<string[]>

async function openFullImageFromQueue(page: Page, prompt: string) {
  const originals = await db(
    page,
    'return (await db.completed.toArray()).map(row => row.base64String)'
  )
  const images = page.getByAltText(prompt)
  await images.first().click()
  await expect
    .poll(() =>
      images.evaluateAll(
        (nodes, originals) =>
          nodes.some((img) =>
            originals.includes((img.getAttribute('src') || '').split(',')[1])
          ),
        originals as string[]
      )
    )
    .toBe(true)
}

const optOutOfBatching = async (page: Page) => {
  await page.goto('/artbot/settings?panel=generation')
  const toggle = page.getByLabel('Batch image requests', { exact: true })
  // The generation panel loads separately from the Settings shell.
  await toggle.waitFor()
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await page.reload()
  await toggle.waitFor()
  await expect(toggle).not.toBeChecked()
}

const requestImages = async (page: Page, prompt: string, count: number) => {
  await page.goto('/artbot/create')
  await page.waitForLoadState('networkidle')
  await page.getByPlaceholder('Describe your image').fill(prompt)
  await page.locator('input[max="200"]:not([type="range"])').fill(String(count))
  if (count === 4)
    await expect(
      page.getByText('4 images · 1 Horde request').first()
    ).toBeVisible()
  if (count === 45)
    await expect(
      page.getByText('45 images · 3 Horde requests (20 + 20 + 5)').first()
    ).toBeVisible()
  await page.getByTitle('Create new image').first().click()
}

for (const count of [1, 2]) {
  test(`Create loads the image processing code once, only after submission (n=${count})`, async ({
    page
  }) => {
    const horde = createHorde()
    await horde.install(page)
    await page.setViewportSize({ width: 1400, height: 900 })

    // Check the decoder's diagnostic before and after submission, so a
    // changed chunk hash is harmless and a stale marker fails the test.
    const decoderChunks: string[] = []
    await page.route('**/_next/static/chunks/*.js*', async (route) => {
      const response = await route.fetch()
      const script = await response.text()
      if (script.includes('Unable to decode thumbnail source')) {
        decoderChunks.push(route.request().url())
      }
      await route.fulfill({ response })
    })
    await page.goto('/artbot/create')
    await page.getByRole('button', { name: 'Filter image queue' }).waitFor()
    await page.getByRole('button', { name: 'Browse model details' }).waitFor()
    await page
      .locator('input[type="file"]')
      .first()
      .waitFor({ state: 'attached' })
    expect(decoderChunks).toEqual([])

    await page.getByPlaceholder('Describe your image').fill('blue hills')
    await page
      .locator('input[max="200"]:not([type="range"])')
      .fill(String(count))
    await page.getByTitle('Create new image').first().click()
    await expect
      .poll(() => horde.submissions[0]?.params.n, { timeout: 15000 })
      .toBe(count)
    horde.finishAll()
    await expect
      .poll(() => completedIds(page), { timeout: 30000 })
      .toHaveLength(count)
    await page.locator('[data-virtuoso-scroller]').first().waitFor()
    expect(decoderChunks).toHaveLength(1)
  })
}

test('the calculator quotes 20 + 20 + 5 with only two dry runs and no jobs', async ({
  page
}) => {
  const horde = await mockBackend(page)
  // A late SDXL baseline must not close the quote for an already 1024² draft.
  await page.route('**/artbot/api/models/details', async (route) => {
    await page.getByText('Dry-run (kudos estimate)').first().waitFor()
    await route.fallback()
  })
  await page.route('**/api/v2/find_user', (route) =>
    route.fulfill({
      headers: CORS,
      json: { username: 'quote-test', kudos: 100, records: {} }
    })
  )
  await page.addInitScript(() => {
    localStorage.setItem(
      'appConfig',
      JSON.stringify({ v: '1', apiKey: 'test-only' })
    )
  })
  await page.goto('/artbot/create')
  await page.getByPlaceholder('Describe your image').fill('A river')
  await page.locator('input[max="200"]:not([type="range"])').fill('45')
  await page.getByTitle('Estimate with AI Horde').first().click()
  await expect(
    page.getByText('Estimated total for 45 images', { exact: false }).first()
  ).toContainText('15 kudos')
  expect(
    horde.submissions.map(({ params, dry_run }) => [params.n, dry_run])
  ).toEqual([
    [20, true],
    [5, true]
  ])
  expect(await db(page, 'return db.pending.count()')).toBe(0)
})

test('blank or excessive combinations cannot discard a draft or submit partial work', async ({
  page
}) => {
  await mockBackend(page)
  await page.goto('/artbot/create')
  const prompt = page.getByPlaceholder('Describe your image')
  for (const text of ['{|}', '{sun| }', '{a|b}'.repeat(40)]) {
    await prompt.fill(text)
    await expect(page.getByTitle('Create new image').first()).toBeDisabled()
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: /empty|1,000/ })
        .first()
    ).toBeVisible()
    await prompt.press('Control+Enter')
    await expect(prompt).toHaveValue(text)
  }
  await prompt.fill('sun {rising|}')
  await expect(page.getByTitle('Create new image').first()).toBeEnabled()
  expect(await db(page, 'return db.pending.count()')).toBe(0)
})

for (const count of [1, 3]) {
  test(`recovers an accepted request on reload when a backup blocks acknowledgement (n=${count})`, async ({
    page
  }) => {
    const horde = createHorde()
    await horde.install(page)
    if (count === 1) await disableBatching(page)
    const lockKey = 'ArtBotLibrarySelection:operation'
    await page.route(
      /aihorde\.net\/api\/v2\/generate\/async/,
      async (route) => {
        if (route.request().method() === 'POST') {
          await page.evaluate(
            (key) =>
              localStorage.setItem(
                key,
                JSON.stringify({ expires: Date.now() + 60000 })
              ),
            lockKey
          )
        }
        return route.fallback()
      }
    )
    await requestImages(page, 'accepted during backup', count)
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(localStorage).some(
            (key) =>
              key.startsWith('ArtBotBatchAcknowledgement:') &&
              localStorage.getItem(key) === 'batch-1'
          )
        )
      )
      .toBe(true)
    horde.finishAll()
    await page.reload()
    await page.evaluate((key) => localStorage.removeItem(key), lockKey)
    await expect
      .poll(() => completedIds(page), { timeout: 45000 })
      .toHaveLength(count)
    expect(horde.submissions).toHaveLength(1)
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage).some((key) =>
          key.startsWith('ArtBotBatchAcknowledgement:')
        )
      )
    ).toBe(false)
  })
}

test('Processing filter includes submissions and updates queue details at constant wait time', async ({
  page
}) => {
  await mockBackend(page)
  let position = 8
  await page.route(/aihorde\.net\/api\/v2\/generate\/check\//, (route) =>
    route.fulfill({
      headers: CORS,
      json: {
        done: false,
        finished: 0,
        processing: 0,
        waiting: 2,
        wait_time: 20,
        queue_position: position,
        is_possible: position === 8
      }
    })
  )
  await page.goto('/artbot/create')
  await page.waitForFunction(() => Boolean((window as any)._artbotDb?.pending))
  await db(
    page,
    `const row = {batchSize:2, models:['Deliberate'], timestamp:Date.now(), requestedAt:Date.now(), prompt:'filter test'};
    await db.pending.bulkAdd([{...row,jobStatus:'requested',jobId:'submitting'}, {...row,jobStatus:'queued',jobId:'in-queue'}])`
  )
  await page.goto('/artbot/pending')
  await page.locator('button:has(svg.tabler-icon-filter)').click()
  await page.getByRole('checkbox', { name: 'Processing (2)' }).click()
  await expect(
    page.getByText('Waiting for response...', { exact: false }).first()
  ).toBeVisible()
  await expect(page.getByText(/queue position: 8/i).first()).toBeVisible()
  position = 2
  await expect(page.getByText(/queue position: 2/i).first()).toBeVisible()
  await expect(
    page.getByText(/There are currently no workers available/).first()
  ).toBeVisible()
})

test('checking a stalled single keeps its original Horde request', async ({
  page
}) => {
  const horde = createHorde(1)
  await horde.install(page)
  await disableBatching(page)
  await requestImages(page, 'slow single', 1)
  await expect
    .poll(() =>
      db(
        page,
        "return (await db.pending.where('jobId').equals('batch-1').first())?.jobStatus"
      )
    )
    .toBe('processing')
  await page.clock.setFixedTime(new Date(Date.now() + 90000))
  await page.goto('/artbot/pending')
  await page.getByRole('button', { name: 'Check status' }).click()
  horde.finishAll()
  await expect
    .poll(() => completedIds(page), { timeout: 30000 })
    .toHaveLength(1)
  expect(horde.submissions).toHaveLength(1)
  expect(horde.deletes).toEqual([])
})

test('checking a stalled batch keeps its Horde request and collects the result', async ({
  page
}) => {
  const horde = createHorde(1)
  await horde.install(page)
  await requestImages(page, 'slow batch', 2)
  await expect.poll(() => horde.submissions.length).toBe(1)
  await expect
    .poll(() =>
      db(
        page,
        "return (await db.pending.where('jobId').equals('batch-1').first())?.jobStatus"
      )
    )
    .toBe('processing')
  await page.clock.setFixedTime(new Date(Date.now() + 90000))
  await page.goto('/artbot/pending')
  const check = page.getByRole('button', { name: 'Check status' })
  await check.click()
  horde.finishAll()
  await expect
    .poll(() => completedIds(page), { timeout: 30000 })
    .toHaveLength(2)
  expect(horde.submissions).toHaveLength(1)
  expect(horde.deletes).toEqual([])
})

test('requests several images as one batch and saves each image', async ({
  page
}) => {
  test.setTimeout(90000)
  // Tall, because gallery and related-image tiles lazy-load into view.
  await page.setViewportSize({ width: 1280, height: 4000 })
  const horde = createHorde()
  await horde.install(page)

  await requestImages(page, 'five foxes in the snow', 5)

  await expect.poll(() => horde.submissions.length).toBe(1)
  expect(horde.submissions[0].params.n).toBe(5)

  await page.getByRole('link', { name: 'Pending', exact: true }).first().click()
  await expect(
    page.getByText('Images: 5 (0 saved)', { exact: false }).first()
  ).toBeVisible()

  // Images arrive while the rest are still running.
  horde.finish('batch-1', 2)
  await expect
    .poll(() => completedIds(page), { timeout: 30000 })
    .toEqual(['batch-1-img-0', 'batch-1-img-1'])

  await expect(
    page.getByText('Images: 5 (2 saved)', { exact: false }).first()
  ).toBeVisible()
  await expect(page.getByText('1 processing · 2 waiting').first()).toBeVisible()
  horde.finish('batch-1', 3)
  await expect
    .poll(() => completedIds(page), { timeout: 30000 })
    .toEqual([0, 1, 2, 3, 4].map((index) => `batch-1-img-${index}`))
  expect(horde.submissions).toHaveLength(1)

  // The pending page shows one finished card per image.
  await expect(page).toHaveURL(/\/artbot\/pending/)
  // The list is virtualized, so count rows from the heading and the cache it
  // renders from.
  await expect(
    page.getByRole('heading', { name: 'Image queue: All images (5)' })
  ).toBeVisible()
  await expect(page.getByRole('button', { name: 'View' }).first()).toBeVisible()
  expect(
    await page.evaluate(() =>
      (window as any)._artbot
        .getAllPendingJobs()
        .map((row: any) => [row.jobId, row.jobStatus])
        .sort()
    )
  ).toEqual([0, 1, 2, 3, 4].map((index) => [`batch-1-img-${index}`, 'done']))

  await page.reload()
  await expect(
    page.getByRole('heading', { name: 'Image queue: All images (5)' })
  ).toBeVisible()
  expect(await db(page, 'return await db.pending.count()')).toBe(5)
  // A missing thumbnail can be hidden by the full-size image fallback.
  expect(
    await db(
      page,
      'return (await db.pending.toArray()).every(row => row.thumbnail?.length > 0)'
    )
  ).toBe(true)
  await openFullImageFromQueue(page, 'five foxes in the snow')

  // Each image opens on its own page, with its siblings as related images.
  await page.goto('/artbot/image/batch-1-img-3')
  await expect(
    page.getByAltText('five foxes in the snow').first()
  ).toBeVisible()
  await expect(page.getByText('Showing 5 related images')).toBeVisible()
  await expect(
    page.locator('a[href="/artbot/image/batch-1-img-0"]').first()
  ).toBeVisible()

  // The gallery shows all five.
  await page.goto('/artbot/images')
  await expect(
    page.locator('a[href^="/artbot/image/batch-1-img-"]')
  ).toHaveCount(5)
})

test('a single image resumes its download after reload even if Horde drops the job', async ({
  page
}) => {
  const horde = createHorde()
  await horde.install(page)
  let downloads = 0
  await disableBatching(page)
  await page.route('https://r2.example.test/**', (route) => {
    downloads++
    return downloads === 1 ? route.abort() : route.fallback()
  })
  await page.setViewportSize({ width: 1400, height: 900 })
  await requestImages(page, 'a recovered download', 1)
  await expect.poll(() => horde.submissions.length).toBe(1)
  horde.finishAll()
  await expect(
    page.getByText('Retrying download · no new request').first()
  ).toBeVisible({ timeout: 30000 })

  horde.requests.clear()
  await page.reload()
  await page.getByRole('button', { name: 'Filter image queue' }).waitFor()
  await expect
    .poll(() => completedIds(page), { timeout: 30000 })
    .toEqual(['batch-1'])
  expect(horde.submissions).toHaveLength(1)
  expect(downloads).toBe(2)
  await page.goto('/artbot/images')
  await expect(page.locator('a[href="/artbot/image/batch-1"]')).toHaveCount(1)
})

test('a reload in the middle of a batch neither resubmits nor loses images', async ({
  page
}) => {
  test.setTimeout(90000)
  const horde = createHorde()
  await horde.install(page)

  await requestImages(page, 'a reloaded batch', 4)
  await expect.poll(() => horde.submissions.length).toBe(1)
  expect(horde.submissions[0].params.n).toBe(4)
  horde.finish('batch-1', 1)
  await expect
    .poll(() => completedIds(page), { timeout: 30000 })
    .toEqual(['batch-1-img-0'])

  await page.reload()
  horde.finishAll()

  await expect
    .poll(() => completedIds(page), { timeout: 30000 })
    .toEqual([0, 1, 2, 3].map((index) => `batch-1-img-${index}`))
  expect(horde.submissions).toHaveLength(1)
})

test('counting survives a failed gallery write and a lost acknowledgement across reload', async ({
  page
}) => {
  test.setTimeout(90000)
  const horde = createHorde()
  await horde.install(page)
  const deliveries: string[] = []
  const counted = new Set<string>()
  let offline = true
  await page.route('**/artbot/api/telemetry', async (route) => {
    const { event, generationId } = route.request().postDataJSON()
    if (event !== 'IMAGE_RECEIVED_FROM_API') return route.fallback()
    deliveries.push(generationId)
    counted.add(generationId)
    if (offline) return route.abort()
    return route.fulfill({ json: { status: 'ok' } })
  })

  await requestImages(page, 'count each result', 4)
  await expect.poll(() => horde.submissions.length).toBe(1)
  await page.evaluate(() => {
    const table = (window as any)._artbotDb.completed
    const put = table.put.bind(table)
    table.put = (...args: any[]) => {
      if ((window as any).allowSave) return put(...args)
      ;(window as any).saveFailed = true
      throw new Error('Simulated failed gallery write')
    }
  })
  horde.finishAll()
  await page.waitForFunction(() => (window as any).saveFailed)
  expect(await completedIds(page)).toEqual([])
  expect(deliveries).toEqual([])
  await page.evaluate(() => {
    ;(window as any).allowSave = true
  })
  await expect
    .poll(() => completedIds(page), { timeout: 30000 })
    .toHaveLength(4)
  await expect.poll(() => deliveries.length).toBeGreaterThan(0)
  expect(counted.size).toBe(1)
  await page.reload()
  offline = false
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => counted.size, { timeout: 15000 }).toBe(4)
  expect([...counted].sort()).toEqual(await completedIds(page))
  expect(deliveries.length).toBeGreaterThan(4)
  await expect
    .poll(() =>
      db(page, "return db.settings.where({name: 'pendingImageCount'}).count()")
    )
    .toBe(0)
  expect(horde.submissions).toHaveLength(1)
})

test('an invalid count receipt does not block later images', async ({
  page
}) => {
  const horde = createHorde()
  await horde.install(page)
  const deliveries: string[] = []
  await page.route('**/artbot/api/telemetry', async (route) => {
    const { event, generationId } = route.request().postDataJSON()
    if (event !== 'IMAGE_RECEIVED_FROM_API') return route.fallback()
    deliveries.push(generationId)
    if (generationId === 'rejected')
      return route.fulfill({
        status: 400,
        json: { status: 'invalid generation' }
      })
    return route.fulfill({ json: { status: 'ok' } })
  })
  await page.goto('/artbot/images')
  await page.waitForFunction(() => !!(window as any)._artbotDb?.settings)
  await page.evaluate(async () => {
    const name = 'pendingImageCount'
    await (window as any)._artbotDb.settings.bulkAdd(
      ['invalid key', 'rejected', 'valid'].map((generationId) => ({
        name,
        generationId
      }))
    )
    window.dispatchEvent(new Event('online'))
  })
  await expect
    .poll(() =>
      db(page, "return db.settings.where({name: 'pendingImageCount'}).count()")
    )
    .toBe(0)
  expect(deliveries).toEqual(['rejected', 'valid'])
})

test('splits more than 20 images into several batches', async ({ page }) => {
  test.setTimeout(120000)
  const horde = createHorde()
  await horde.install(page)

  await requestImages(page, 'forty five cats', 45)

  await expect
    .poll(() => horde.submissions.map((body) => body.params.n), {
      timeout: 30000
    })
    .toEqual([20, 20, 5])
  horde.finishAll()

  await expect
    .poll(async () => (await completedIds(page)).length, { timeout: 60000 })
    .toBe(45)
  expect(new Set(await completedIds(page)).size).toBe(45)
})

test('a tab opened before submission takes over without reloading', async ({
  page,
  context
}) => {
  const horde = createHorde()
  await horde.install(page)
  const other = await context.newPage()
  await horde.install(other)
  await other.goto('/artbot/pending')
  await expect(other.getByText(/No images pending/).first()).toBeVisible()
  await page.bringToFront()
  await requestImages(page, 'handoff before submission', 3)
  await expect.poll(() => horde.submissions.length).toBe(1)
  await expect(other.getByText(/Images: 3/).first()).toBeVisible()
  await page.close()
  await other.bringToFront()
  horde.finishAll()
  await expect
    .poll(() => completedIds(other), { timeout: 30000 })
    .toHaveLength(3)
  await expect(
    other.getByRole('heading', { name: 'Image queue: All images (3)' })
  ).toBeVisible()
  await expect(
    other.getByRole('button', { name: 'View' }).first()
  ).toBeVisible()
  expect(horde.submissions).toHaveLength(1)
})

test('two tabs share a batch without submitting it twice', async ({
  page,
  context
}) => {
  test.setTimeout(90000)
  const horde = createHorde()
  await horde.install(page)

  await requestImages(page, 'a batch across two tabs', 6)
  await expect.poll(() => horde.submissions.length).toBe(1)

  const second = await context.newPage()
  await horde.install(second)
  await second.goto('/artbot/pending')
  await second.bringToFront()
  await second.waitForFunction(() => !!(window as any)._artbotDb?.completed)
  horde.finish('batch-1', 3)
  await page.bringToFront()
  horde.finishAll()

  await expect
    .poll(() => completedIds(second), { timeout: 45000 })
    .toEqual([0, 1, 2, 3, 4, 5].map((index) => `batch-1-img-${index}`))
  await second.bringToFront()
  await second.waitForTimeout(3000)
  expect(horde.submissions).toHaveLength(1)
  expect(await completedIds(page)).toHaveLength(6)
})

test('removing a stale error in the queue leaves a second tab’s retry running', async ({
  page,
  context
}) => {
  const horde = createHorde()
  await horde.install(page)
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.route(
    /aihorde\.net\/api\/v2\/generate\/async/,
    (route) =>
      route.fulfill({
        status: 400,
        headers: CORS,
        json: { message: 'Initial rejection' }
      }),
    { times: 1 }
  )
  await requestImages(page, 'retry from another tab', 2)
  await expect
    .poll(() => db(page, 'return (await db.pending.toArray())[0]?.jobStatus'))
    .toBe('error')
  await page.getByAltText('Pending image').first().click({ force: true })
  const remove = page.getByRole('button', { name: 'Remove', exact: true })
  await expect(remove).toBeVisible()
  const other = await context.newPage()
  await horde.install(other)
  await other.goto('/artbot/pending')
  await other.getByRole('button', { name: 'Request again' }).click()
  await expect
    .poll(() => db(other, 'return (await db.pending.toArray())[0]?.jobId'))
    .toBe('batch-1')
  await page.bringToFront()
  await remove.click()
  await expect(remove).toHaveCount(0)
  expect(horde.deletes).toEqual([])
  horde.finishAll()
  await expect
    .poll(() => completedIds(page), { timeout: 30000 })
    .toHaveLength(2)
  expect(horde.submissions).toHaveLength(1)
})

test('a second tab can cancel a slow submission after the stale-claim timeout', async ({
  page,
  context
}) => {
  const horde = createHorde()
  await horde.install(page)
  let release!: () => void
  const responseGate = new Promise<void>((resolve) => {
    release = resolve
  })
  let started = false
  await page.route(/aihorde\.net\/api\/v2\/generate\/async/, async (route) => {
    if (route.request().method() === 'POST') {
      started = true
      await responseGate
    }
    return route.fallback()
  })
  try {
    await requestImages(page, 'slow submission across tabs', 3)
    await expect.poll(() => started).toBe(true)
    await page.getByRole('button', { name: 'Filter image queue' }).click()
    await page.getByRole('checkbox', { name: 'Processing (1)' }).click()
    await expect(
      page.getByText('Job requested...', { exact: false }).first()
    ).toBeVisible()
    const second = await context.newPage()
    await horde.install(second)
    await second.clock.setFixedTime(new Date(Date.now() + 125000))
    await second.goto('/artbot/pending')
    await expect(
      second.getByText('Waiting for response...', { exact: false }).first()
    ).toBeVisible()
    await second.getByRole('button', { name: 'Cancel' }).first().click()
    await expect(
      second.getByText('Cancelling…', { exact: true }).first()
    ).toBeVisible()
  } finally {
    release()
  }
  await expect.poll(() => horde.deletes).toEqual(['batch-1'])
  expect(horde.submissions).toHaveLength(1)
})

test('cancelling a batch keeps the images that already finished', async ({
  page
}) => {
  test.setTimeout(90000)
  const horde = createHorde()
  await horde.install(page)

  await requestImages(page, 'a cancelled batch', 4)
  await expect.poll(() => horde.submissions.length).toBe(1)
  horde.finish('batch-1', 1)
  await expect
    .poll(() => completedIds(page), { timeout: 30000 })
    .toEqual(['batch-1-img-0'])
  let release!: () => void
  const downloadGate = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('https://r2.example.test/batch-1-1.webp', async (route) => {
    await downloadGate
    return route.fallback()
  })

  // This image finishes at cancellation. A normal status poll must not start
  // its gated download before the DELETE has returned its final image list.
  await page.route(/aihorde\.net\/api\/v2\/generate\/status\//, (route) => {
    if (route.request().method() === 'DELETE') horde.finish('batch-1', 1)
    return route.fallback()
  })
  await page.goto('/artbot/pending')
  await page.getByRole('button', { name: 'Cancel' }).first().click()

  try {
    await expect.poll(() => horde.deletes).toEqual(['batch-1'])
    await expect(
      page.getByText('Saving finished images…', { exact: true }).first()
    ).toBeVisible()
  } finally {
    release()
  }
  await expect
    .poll(() => completedIds(page), { timeout: 15000 })
    .toEqual(['batch-1-img-0', 'batch-1-img-1'])
  await expect(page.getByRole('button', { name: 'Cancel' })).toHaveCount(0)
})

test('the open Create panel tracks cancellation through the final image download', async ({
  page
}) => {
  const horde = createHorde()
  await horde.install(page)
  await requestImages(page, 'panel cancellation', 2)
  await expect.poll(() => horde.submissions.length).toBe(1)
  await expect(
    page.getByText('Processing...', { exact: false }).first()
  ).toBeVisible()
  let releaseDelete!: () => void
  let releaseImage!: () => void
  const deletion = new Promise<void>((resolve) => {
    releaseDelete = resolve
  })
  const download = new Promise<void>((resolve) => {
    releaseImage = resolve
  })
  await page.route(
    /aihorde\.net\/api\/v2\/generate\/status\//,
    async (route) => {
      if (route.request().method() === 'DELETE') {
        await deletion
        horde.finish('batch-1', 1)
      }
      return route.fallback()
    }
  )
  await page.route('https://r2.example.test/**', async (route) => {
    await download
    return route.fallback()
  })
  try {
    await page.getByRole('button', { name: 'Remove pending job' }).click()
    await expect(page.getByText('Cancelling…', { exact: true })).toBeVisible()
    releaseDelete()
    await expect(
      page.getByText('Saving finished images…', { exact: true })
    ).toBeVisible()
  } finally {
    releaseDelete()
    releaseImage()
  }
  await expect.poll(() => completedIds(page)).toEqual(['batch-1-img-0'])
  expect(horde.deletes).toEqual(['batch-1'])
})

test('deleting one image of a batch keeps the others', async ({ page }) => {
  test.setTimeout(90000)
  const horde = createHorde()
  await horde.install(page)

  await requestImages(page, 'three owls', 3)
  await expect.poll(() => horde.submissions.length).toBe(1)
  horde.finishAll()
  await expect
    .poll(async () => (await completedIds(page)).length, { timeout: 30000 })
    .toBe(3)

  await page.goto('/artbot/image/batch-1-img-1')
  await expect(page.getByAltText('three owls').first()).toBeVisible()
  // The image page's Delete key opens the same confirmation as its trash icon.
  await page.keyboard.press('Delete')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Delete image')).toBeVisible()
  await dialog.getByRole('button').first().click()

  await expect
    .poll(() => completedIds(page), { timeout: 15000 })
    .toEqual(['batch-1-img-0', 'batch-1-img-2'])
})

test('with batching off, several images are still separate requests', async ({
  page
}) => {
  test.setTimeout(90000)
  const horde = createHorde()
  await horde.install(page)

  await optOutOfBatching(page)
  await requestImages(page, 'three separate cats', 3)

  await expect
    .poll(() => horde.submissions.map((body) => body.params.n), {
      timeout: 30000
    })
    .toEqual([1, 1, 1])

  horde.finishAll()
  await expect
    .poll(() => completedIds(page), { timeout: 30000 })
    .toEqual(['batch-1', 'batch-2', 'batch-3'])
  await page.goto('/artbot/pending')
  await expect(page.getByRole('button', { name: 'View' }).first()).toBeVisible()
  expect(
    await db(
      page,
      `return (await db.pending.toArray()).every(row =>
        row.thumbnail && row.hordeRequestId === row.jobId &&
        !row.base64String && !row.generations && !row.source_image)`
    )
  ).toBe(true)
  await openFullImageFromQueue(page, 'three separate cats')
  expect(horde.submissions).toHaveLength(3)
})
