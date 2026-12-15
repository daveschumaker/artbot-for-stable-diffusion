import { expect, test } from '@playwright/test'
import {
  createTestImage,
  finishFixtureSetup,
  mockBackend,
  trackPageErrors
} from './helpers'

test('clearing and closing cards updates both queue tabs and keeps gallery images', async ({
  page,
  context
}) => {
  await mockBackend(page)
  await page.goto('/artbot/settings')
  await page.waitForFunction(() => !!(window as any)._artbotDb?.pending)
  await page.evaluate(
    async (thumbnail) => {
      const db = (window as any)._artbotDb
      const done = ['a', 'b'].map((jobId) => ({
        jobId,
        prompt: 'finished ' + jobId,
        jobStatus: 'done',
        timestamp: Date.now(),
        models: ['Deliberate'],
        thumbnail,
        width: 64,
        height: 64
      }))
      await db.completed.bulkAdd(
        done.map((job) => ({ ...job, base64String: thumbnail }))
      )
      await db.pending.bulkAdd([
        ...done,
        {
          jobId: 'error',
          jobStatus: 'error',
          errorMessage: 'Queue test error',
          timestamp: Date.now(),
          models: ['Deliberate'],
          prompt: 'failed request'
        }
      ])
    },
    (await createTestImage()).toString('base64')
  )
  await finishFixtureSetup(page)
  const other = await context.newPage()
  await mockBackend(other)
  const tabs = [page, other]
  const expectCount = async (count: number) => {
    for (const tab of tabs) {
      await expect(
        tab.getByRole('heading', {
          name: 'Image queue: All images (' + count + ')'
        })
      ).toBeVisible({ timeout: 15000 })
    }
  }
  await Promise.all(tabs.map((tab) => tab.goto('/artbot/pending')))
  await expectCount(3)
  const clear = page.getByRole('button', { name: 'Clear jobs' })
  await clear.click()
  await page.getByRole('button', { name: 'Error', exact: true }).click()
  await expectCount(2)
  await other.getByRole('button', { name: 'Remove from queue' }).first().click()
  await expectCount(1)
  await clear.click()
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await expectCount(0)
  expect(
    await page.evaluate(async () => {
      const db = (window as any)._artbotDb
      return [await db.pending.count(), await db.completed.count()]
    })
  ).toEqual([0, 2])
})

test('large histories load visible cards only, including after a resize and sort', async ({
  page
}) => {
  const errors = trackPageErrors(page)
  await mockBackend(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/artbot/settings')
  await page.waitForFunction(() => !!(window as any)._artbotDb)
  await page.evaluate(
    async (thumbnail) => {
      const db = (window as any)._artbotDb
      const rows = Array.from({ length: 200 }, (_, i) => ({
        jobId: 'history-' + i,
        prompt: 'history image ' + i,
        jobStatus: 'done',
        models: ['Deliberate'],
        width: 64,
        height: 64,
        thumbnail,
        // Reverse insertion order so an id-based sort fails.
        timestamp: 1700000000000 - i
      }))
      await db.completed.bulkAdd(
        rows.map((row) => ({ ...row, base64String: thumbnail }))
      )
      await db.pending.bulkAdd(rows)
    },
    (await createTestImage()).toString('base64')
  )

  await page.goto('/artbot/create')
  await page.getByRole('button', { name: 'Browse model details' }).waitFor()
  const loaded = () =>
    page.evaluate(() =>
      (window as any)._artbot
        .getAllPendingJobs()
        .filter((row: any) => row.jobStatus === 'done' && row.thumbnail)
        .map((row: any) => row.jobId)
    )
  expect(await loaded()).toEqual([])
  // Hold the virtual scroller on desktop. The first cards should already
  // be visible, without fetching the entire history to fill the gap.
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let blocked = false
  await page.route('**/_next/static/chunks/*.js*', async (route) => {
    const response = await route.fetch()
    if ((await response.text()).includes('data-virtuoso-scroller')) {
      blocked = true
      await held
    }
    await route.fulfill({ response })
  })
  const firstImage = page.getByAltText('Completed image').first()
  try {
    await page.setViewportSize({ width: 1400, height: 900 })
    await expect.poll(() => blocked, { timeout: 30000 }).toBe(true)
    await expect(firstImage).toBeVisible()
    await expect(page.locator('[data-virtuoso-scroller]')).toHaveCount(0)
    expect((await loaded()).length).toBeLessThanOrEqual(4)
  } finally {
    release()
  }
  await page.locator('[data-virtuoso-scroller]').first().waitFor()
  await page.unroute('**/_next/static/chunks/*.js*')
  await expect
    .poll(() =>
      firstImage.evaluate((image: HTMLImageElement) => image.naturalWidth)
    )
    .toBeGreaterThan(1)
  await expect.poll(loaded).toContain('history-199')
  expect(await loaded()).not.toContain('history-0')
  await page.getByRole('button', { name: 'Show newest images first' }).click()
  await expect.poll(loaded).toContain('history-0')
  expect((await loaded()).length).toBeLessThan(50)

  await page.getByAltText('Completed image').first().click()
  await page.getByAltText('history image 0', { exact: true }).first().waitFor()
  await page.keyboard.press('Escape')

  await page.goto('/artbot/pending')
  await page
    .getByRole('heading', { name: 'Image queue: All images (200)' })
    .waitFor()
  await page.getByText('history image 0', { exact: true }).waitFor()
  const list = page
    .locator('#pending_virtual_list [data-virtuoso-scroller]')
    .first()
  // Virtuoso adjusts scrollHeight as it measures each loaded row. Follow
  // the changing end of the list until the last real card is on screen.
  const last = page.getByText('history image 199', { exact: true })
  await expect(async () => {
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    await expect(last).toBeInViewport({ timeout: 1000 })
  }).toPass({ timeout: 20000 })
  expect((await loaded()).length).toBeLessThan(50)
  expect(errors).toEqual([])
})
