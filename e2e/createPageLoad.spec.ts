/**
 * The create page loads its saved input asynchronously and then replaces the
 * whole form. Before the fields were disabled during that load, anything typed
 * in the first moments (prompt and image count) was overwritten about four
 * times in ten. Each run is a fresh browser page, typing as soon as the prompt
 * box exists, so one run catches the old behaviour only some of the time.
 */
import { expect, test } from '@playwright/test'
import { mockBackend } from './helpers'

test.describe.configure({ retries: 0 })

for (let run = 1; run <= 8; run++) {
  test(`input typed right after the page opens is kept (run ${run})`, async ({
    page
  }) => {
    await mockBackend(page)
    await page.goto('/artbot/create', { waitUntil: 'domcontentloaded' })

    const prompt = page.getByPlaceholder('Describe your image')
    const count = page.locator('input[max="200"]:not([type="range"])')
    // fill() waits for the fields to be enabled, however long the load takes.
    await prompt.fill(`typed right away ${run}`)
    await count.fill('7')

    await page.waitForTimeout(2500)
    await expect(prompt).toHaveValue(`typed right away ${run}`)
    await expect(count).toHaveValue('7')
  })
}

test('a delayed enqueue preserves a newer draft with batching off', async ({
  page
}) => {
  await mockBackend(page)
  await page.goto('/artbot/create')
  const prompt = page.getByPlaceholder('Describe your image')
  await prompt.fill('submitted prompt')
  await page.evaluate(() => {
    const db = (window as any)._artbotDb
    const original = db.pending.bulkAdd.bind(db.pending)
    db.pending.bulkAdd = async (...args: any[]) => {
      await db.constructor.waitFor(
        new Promise((resolve) => {
          ;(window as any).finishEnqueue = resolve
        })
      )
      return original(...args)
    }
  })
  await page.getByTitle('Create new image').first().click()
  await page.waitForFunction(
    () => typeof (window as any).finishEnqueue === 'function'
  )
  await prompt.fill('my next draft')
  await page.evaluate(() => (window as any).finishEnqueue())
  await expect(
    page.getByText('Image requested!', { exact: true }).first()
  ).toBeVisible()
  await expect(prompt).toHaveValue('my next draft')
})

test('the fields are usable once the saved input has loaded', async ({
  page
}) => {
  await mockBackend(page)
  await page.goto('/artbot/create')
  // The server-rendered header can be network-idle before Create even mounts.
  // Give saved input the same five-second assertion window once the form exists.
  const prompt = page.getByPlaceholder('Describe your image')
  await prompt.waitFor({ state: 'visible' })
  await expect(prompt).toBeEnabled()
  await expect(
    page.locator('input[max="200"]:not([type="range"])')
  ).toBeEnabled()
  await expect(page.getByTitle('Create new image').first()).toBeEnabled()
})
