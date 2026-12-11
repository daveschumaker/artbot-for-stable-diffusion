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

test('the fields are usable once the saved input has loaded', async ({
  page
}) => {
  await mockBackend(page)
  await page.goto('/artbot/create')
  await page.waitForLoadState('networkidle')

  await expect(page.getByPlaceholder('Describe your image')).toBeEnabled()
  await expect(
    page.locator('input[max="200"]:not([type="range"])')
  ).toBeEnabled()
  await expect(page.getByTitle('Create new image').first()).toBeEnabled()
})
