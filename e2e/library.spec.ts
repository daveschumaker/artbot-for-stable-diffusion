/**
 * Runs the app against a library of real AI Horde images. Regenerate the
 * fixture with `npm run test:generate-library`.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, Page, test } from '@playwright/test'
import {
  expectImageToDisplay,
  expectNoCrash,
  finishFixtureSetup
} from './helpers'

const library = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures/library.json'), 'utf8')
)

const realImages: any[] = library.completed
const errorJob = library.pending.find(
  (job: any) => job.fixtureName === 'pending-error'
)

const blockNetwork = async (page: Page) => {
  await page.route(
    (url) =>
      ['http:', 'https:'].includes(url.protocol) &&
      url.hostname !== 'localhost',
    (route) =>
      route.fulfill({
        status: 200,
        headers: { 'access-control-allow-origin': '*' },
        json: {}
      })
  )
  await page.route('**/artbot/api/**', (route) =>
    route.fulfill({ status: 200, json: { success: true } })
  )
}

const seed = async (
  page: Page,
  tables: { completed?: any[]; pending?: any[] }
) => {
  await page.goto('/artbot/images')
  await page.waitForFunction(() =>
    Boolean((window as any)._artbotDb?.completed)
  )
  await page.evaluate(async ({ completed = [], pending = [] }) => {
    const db = (window as any)._artbotDb
    await db.completed.bulkAdd(completed)
    await db.pending.bulkAdd(pending)
  }, tables)
  await finishFixtureSetup(page)
}

test.beforeEach(async ({ page }) => {
  // A tall window, because gallery tiles lazy-load as they scroll into view.
  await page.setViewportSize({ width: 1280, height: 4000 })
  await blockNetwork(page)
})

test('the gallery shows every image in a real library', async ({ page }) => {
  await seed(page, { completed: realImages })
  await page.reload()

  for (const { jobId } of realImages) {
    await expect(
      page.locator(`a[href="/artbot/image/${jobId}"]`).first()
    ).toBeVisible()
  }

  await expectNoCrash(page)
})

test('gallery loads thumbnails and a single count before fetching the viewer on demand', async ({
  page
}) => {
  const details: string[] = []
  const viewer: string[] = []
  page.on('request', (request) => {
    if (request.url().includes('/artbot/image/tile-'))
      details.push(request.url())
  })
  await page.route('**/_next/static/chunks/*.js*', async (route) => {
    const response = await route.fetch()
    if ((await response.text()).includes('image-details-content')) {
      viewer.push(route.request().url())
    }
    await route.fulfill({ response })
  })
  await page.goto('/artbot/create')
  await page.getByRole('button', { name: 'Filter image queue' }).waitFor()
  await page.evaluate(async (fixture) => {
    const table = (window as any)._artbotDb.completed
    await table.bulkAdd(
      Array.from({ length: 1000 }, (_, i) => ({
        ...fixture,
        jobId: 'tile-' + i,
        parentJobId: 'batch-' + Math.floor(i / 5),
        prompt: 'gallery tile ' + i,
        timestamp: 1700000000000 + i,
        upscaled: i % 10 === 0
      }))
    )
    const count = table.count.bind(table)
    ;(window as any).galleryCounts = 0
    table.count = () => {
      ;(window as any).galleryCounts++
      return count()
    }
  }, realImages[0])
  await page.locator('header a[href="/artbot/images"]:visible').first().click()
  const tile = page.locator('a[href="/artbot/image/tile-999"] img')
  await expect(tile).toHaveAttribute('src', /^data:image\//)
  await expect
    .poll(() => tile.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(1)
  await expect(page.getByText(/Showing 1 - 50 of 1000/)).toBeVisible()
  await page.waitForLoadState('networkidle')
  expect(await page.evaluate(() => (window as any).galleryCounts)).toBe(1)
  expect(details).toEqual([])
  expect(viewer).toEqual([])

  await tile.hover()
  await expect(page.getByRole('tooltip')).toContainText('gallery tile 999')
  await page.locator('a[href="/artbot/image/tile-998"] img').hover()
  await expect(page.getByRole('tooltip')).toContainText('gallery tile 998')
  await page.evaluate(() => {
    const app = window as any
    app.originalReads = []
    app._artbotDb.completed.hook('reading', (row: any) => {
      if (row) app.originalReads.push(row.jobId)
      return row
    })
  })
  expect(
    await tile.evaluate((img: HTMLImageElement) => img.src.split(',')[1])
  ).toBe(realImages[0].thumbnail)
  await tile.click()
  const image = page.locator('#image-modal #image-src img').first()
  await expect(image).toHaveAttribute('alt', 'gallery tile 999')
  await expect(
    page.locator('#image-params-wrapper img').first()
  ).toHaveAttribute('src', /^data:image\//)
  expect(
    await image.evaluate((img: HTMLImageElement) => img.src.split(',')[1])
  ).toBe(realImages[0].base64String)
  expect(await page.evaluate(() => (window as any).originalReads)).toEqual([
    'tile-999'
  ])
  await page.keyboard.press('ArrowRight')
  await expect(image).toHaveAttribute('alt', 'gallery tile 998')
  await page.keyboard.press('ArrowLeft')
  await expect(image).toHaveAttribute('alt', 'gallery tile 999')
  // Dispatch before either asynchronous original lookup can finish.
  await page.evaluate(() => {
    for (let i = 0; i < 2; i++)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
  })
  await expect(image).toHaveAttribute('alt', 'gallery tile 997')
  await page.keyboard.press('Escape')
  await expect(image).toHaveCount(0)
  await expect
    .poll(() => page.evaluate(() => (window as any).galleryCounts))
    .toBe(2)
  expect(viewer).toHaveLength(1)
  const readIds: string[] = await page.evaluate(
    () => (window as any).originalReads
  )
  expect([...new Set(readIds)].sort()).toEqual([
    'tile-997',
    'tile-998',
    'tile-999'
  ])

  await page.getByTitle('Filter images', { exact: true }).click()
  await page.getByRole('button', { name: 'Show upscaled' }).click()
  await expect(page.getByText(/Showing 1 - 50 of 100 upscaled/)).toBeVisible()
  await page.evaluate(() => {
    const app = window as any
    app.galleryReads = 0
    app._artbotDb.completed.hook('reading', (row: unknown) => {
      app.galleryReads++
      return row
    })
  })
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('a[href="/artbot/image/tile-490"]')).toBeVisible()
  expect(await page.evaluate(() => (window as any).galleryReads)).toBe(50)
  await page.getByTitle('Change layout').click()
  await page.getByRole('button', { name: 'Sort by Oldest' }).click()
  await expect(page.locator('a[href="/artbot/image/tile-500"]')).toBeVisible()
  await page.goBack()
  await expect(page.locator('a[href="/artbot/image/tile-490"]')).toBeVisible()
  expect(await page.evaluate(() => (window as any).galleryCounts)).toBe(2)
  // Sorting and returning to warm pages should not reread the originals.
  expect(await page.evaluate(() => (window as any).galleryReads)).toBe(50)

  // A committed change should refresh the open page without navigation.
  await page.evaluate(async () => {
    const table = (window as any)._artbotDb.completed
    await table.where('jobId').equals('tile-490').modify({ upscaled: false })
  })
  await expect(page.getByText(/Showing 51 - 99 of 99 upscaled/)).toBeVisible()
  await expect(page.locator('a[href="/artbot/image/tile-490"]')).toHaveCount(0)
})

test('both layouts display saved data URLs and originals without a thumbnail', async ({
  page
}) => {
  const fixture = realImages[0]
  const thumbnail = 'data:image/jpeg;base64,' + fixture.thumbnail
  await seed(page, {
    completed: [
      { ...fixture, jobId: 'url', prompt: 'saved URL', thumbnail },
      { ...fixture, jobId: 'original', thumbnail: '' }
    ]
  })
  await page.reload()
  for (const grid of [false, true]) {
    if (grid) {
      await page.getByTitle('Change layout').click()
      await page.getByRole('button', { name: 'Square Grid' }).click()
      await expect(
        page.locator('a[href="/artbot/image/url"] img')
      ).toHaveAttribute('style', /object-fit: cover/)
    }
    await expect(
      page.locator('a[href="/artbot/image/url"] img')
    ).toHaveAttribute('src', thumbnail)
    await expectImageToDisplay(page, 'saved URL')
    const original = page.locator('a[href="/artbot/image/original"] img')
    await expect
      .poll(() =>
        original.evaluate((img: HTMLImageElement) => img.naturalWidth)
      )
      .toBeGreaterThan(1)
    await expect(original).toHaveAttribute(
      'src',
      'data:image/webp;base64,' + fixture.base64String
    )
  }
})

test('the gallery renders every tile at a normal window size', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await seed(page, { completed: realImages })
  await page.reload()

  const tiles = page.locator('a[href^="/artbot/image/"]')
  await expect(tiles).toHaveCount(realImages.length)
  await expect(page.locator('[data-lazy-placeholder]')).toHaveCount(0)

  await page.mouse.wheel(0, 4000)
  await expect(tiles.last()).toBeVisible()
  await expectNoCrash(page)
})

for (const image of realImages) {
  test(`${image.fixtureName} opens and displays`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await seed(page, { completed: [image] })

    await page.goto(`/artbot/image/${image.jobId}`)

    await expectImageToDisplay(page, image.prompt)
    await expectNoCrash(page)
    expect(errors).toEqual([])
  })
}

test('images from one batch appear as related images', async ({ page }) => {
  const batch = realImages.filter((image) =>
    image.fixtureName.startsWith('batch-')
  )
  expect(batch.length).toBeGreaterThan(1)
  await seed(page, { completed: batch })

  await page.goto(`/artbot/image/${batch[0].jobId}`)

  for (const { jobId } of batch.slice(1)) {
    await expect(
      page.locator(`a[href="/artbot/image/${jobId}"]`).first()
    ).toBeVisible()
  }
})

test('a failed job shows its error on the pending page', async ({ page }) => {
  await seed(page, { pending: [errorJob] })

  await page.goto('/artbot/pending')

  await expect(page.getByText(errorJob.errorMessage).first()).toBeVisible()
  await expectNoCrash(page)
})

for (const image of library.legacy) {
  test(`legacy image ${image.jobId} opens`, async ({ page }) => {
    await seed(page, { completed: [image] })

    await page.goto(`/artbot/image/${image.jobId}`)

    await expectImageToDisplay(page, image.prompt)
  })
}
