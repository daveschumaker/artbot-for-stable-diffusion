/**
 * The server-rendered prompt can accept edits before hydration. Other fields
 * wait until restoration so their saved settings cannot overwrite new edits.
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

for (const clear of [false, true]) {
  test(`pre-hydration ${
    clear ? 'clearing' : 'typing'
  } preserves the other saved settings and offers undo`, async ({ page }) => {
    await mockBackend(page)
    await page.goto('/artbot/settings')
    await page.waitForFunction(() => !!(window as any)._artbotDb?.settings)
    await page.evaluate(async () => {
      const settings = (window as any)._artbotDb.settings
      await settings.add({
        name: 'promptInput',
        setting: {
          prompt: 'old draft',
          negative: 'fog',
          numImages: 6,
          models: ['Deliberate']
        }
      })
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route('**/*.js*', async (route) => {
      await gate
      await route.fallback()
    })
    const prompt = page.getByPlaceholder('Describe your image')
    const submit = page.getByTitle('Create new image').first()
    try {
      await page.goto('/artbot/create', { waitUntil: 'commit' })
      await prompt.fill('new draft')
      if (clear) await prompt.fill('')
      await expect(submit).toBeDisabled()
    } finally {
      release()
    }
    await expect(submit).toBeEnabled({ timeout: 30000 })
    const expected = clear ? '' : 'new draft'
    await expect(prompt).toHaveValue(expected)
    await expect(
      page.locator('input[max="200"]:not([type="range"])')
    ).toHaveValue('6')
    const readSaved = () =>
      page.evaluate(async () => {
        const table = (window as any)._artbotDb.settings
        return (await table.where('name').equals('promptInput').first()).setting
      })
    await expect.poll(readSaved).toMatchObject({
      prompt: expected,
      negative: 'fog',
      numImages: 6,
      models: ['Deliberate']
    })
    await page.getByRole('button', { name: 'Restore saved prompt' }).click()
    await expect(prompt).toHaveValue('old draft')
    await expect
      .poll(readSaved)
      .toMatchObject({ prompt: 'old draft', numImages: 6 })
  })
}

test('one draft read on startup and no reload when switching image panels', async ({
  page
}) => {
  await mockBackend(page)
  await page.addInitScript(() => {
    const getAll = IDBIndex.prototype.getAll
    ;(window as any).startupReads = 0
    ;(window as any).draftReads = 0
    IDBIndex.prototype.getAll = function (...args) {
      if (this.objectStore.name === 'settings' && this.name === 'name') {
        // IndexedDB supports both a key range and an options object.
        const arg = args[0]
        const key =
          arg && typeof arg === 'object' && 'query' in arg ? arg.query : arg
        if ((key instanceof IDBKeyRange ? key.lower : key) === 'promptInput') {
          ;(window as any).draftReads++
          if (
            !document.querySelector(
              'textarea[placeholder="Describe your image"]:enabled'
            )
          )
            (window as any).startupReads++
        }
      }
      return getAll.apply(this, args)
    }
  })
  await page.goto('/artbot/create?prompt=original')
  const prompt = page.getByPlaceholder('Describe your image')
  await prompt.fill('a new draft')
  expect(await page.evaluate(() => (window as any).startupReads)).toBe(1)
  // The first autosave also looks up the row id. Wait for that write before
  // counting subsequent reads, then simulate an older draft in storage.
  await page.waitForFunction(async () => {
    const settings = (window as any)._artbotDb.settings
    const row = await settings.where('name').equals('promptInput').first()
    return row?.setting.prompt === 'a new draft'
  })
  await page.evaluate(async () => {
    const settings = (window as any)._artbotDb.settings
    await settings.where('name').equals('promptInput').modify({
      'setting.prompt': 'old draft'
    })
    ;(window as any).draftReads = 0
  })
  await page.getByText('Inpainting', { exact: true }).last().click()
  await page.waitForURL('**/create?panel=inpainting')
  await page.getByText('Image-to-image', { exact: true }).last().click()
  await page.waitForURL('**/create?panel=img2img')
  await expect(prompt).toHaveValue('a new draft')
  expect(await page.evaluate(() => (window as any).draftReads)).toBe(0)
})

test('returning to Create restores the latest draft before mounting the sidebar', async ({
  page
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.goto('/artbot/create')
  const sidebar = page.getByRole('button', { name: 'Filter image queue' })
  await sidebar.waitFor()
  const prompt = page.getByPlaceholder('Describe your image')
  await prompt.fill('before leaving')
  await page.waitForFunction(async () => {
    const settings = (window as any)._artbotDb.settings
    const row = await settings.where('name').equals('promptInput').first()
    return row?.setting.prompt === 'before leaving'
  })
  const header = page.locator('header')
  await header
    .getByRole('link', { name: 'Settings', exact: true })
    .first()
    .click()
  await page.locator('nav[aria-label="Settings sections"]').waitFor()
  await page.evaluate(async () => {
    const settings = (window as any)._artbotDb.settings
    await settings.where('name').equals('promptInput').modify({
      'setting.prompt': 'changed while away'
    })
    const where = settings.where.bind(settings)
    settings.where = (query: any) => {
      const collection = where(query)
      if (query?.name === 'promptInput') {
        const read = collection.toArray.bind(collection)
        collection.toArray = async () => {
          await new Promise<void>((resolve) => {
            ;(window as any).releaseDraft = resolve
          })
          return read()
        }
      }
      return collection
    }
  })
  await header
    .getByRole('link', { name: 'Create', exact: true })
    .first()
    .click()
  await page.waitForFunction(() => !!(window as any).releaseDraft)
  await expect(prompt).toBeDisabled()
  await expect(sidebar).toHaveCount(0)
  await page.evaluate(() => (window as any).releaseDraft())
  await expect(prompt).toHaveValue('changed while away')
  await expect(prompt).toBeEnabled()
  await sidebar.waitFor()
})

test('a stalled queue download leaves prompt edits and submission live', async ({
  page
}) => {
  await mockBackend(page)
  await page.setViewportSize({ width: 1400, height: 900 })
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let blocked = false
  // Identify the sidebar by its accessible label, independent of chunk hashes.
  await page.route('**/_next/static/chunks/*.js*', async (route) => {
    const response = await route.fetch()
    if ((await response.text()).includes('Filter image queue')) {
      blocked = true
      await held
    }
    await route.fulfill({ response })
  })
  try {
    await page.goto('/artbot/create', { waitUntil: 'domcontentloaded' })
    await expect.poll(() => blocked, { timeout: 30000 }).toBe(true)
    const prompt = page.getByPlaceholder('Describe your image')
    await prompt.fill('river at {sunrise|sunset}')
    await expect(page.getByText('Images to request: 2').first()).toBeVisible()
    await prompt.fill('river at sunrise')
    await page.evaluate(() => {
      const db = (window as any)._artbotDb
      const bulkAdd = db.pending.bulkAdd.bind(db.pending)
      db.pending.bulkAdd = (rows: any[], ...args: any[]) => {
        ;(window as any).queuedPrompts = rows.map((row) => row.prompt)
        return bulkAdd(rows, ...args)
      }
    })
    await page.getByTitle('Create new image').first().click()
    await expect
      .poll(() => page.evaluate(() => (window as any).queuedPrompts), {
        timeout: 15000
      })
      .toEqual(['river at sunrise'])
  } finally {
    release()
  }
  await page.getByRole('button', { name: 'Filter image queue' }).waitFor()
})

test('a delayed enqueue preserves a newer draft with batching off', async ({
  page
}) => {
  await mockBackend(page)
  await page.goto('/artbot/create')
  const prompt = page.getByPlaceholder('Describe your image')
  await prompt.fill('submitted prompt')
  await page.waitForFunction(() => !!(window as any)._artbotDb?.pending)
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
  // The prompt is available first. Wait for full restoration before checking the other fields.
  const prompt = page.getByPlaceholder('Describe your image')
  await expect(page.getByTitle('Create new image').first()).toBeEnabled({
    timeout: 30000
  })
  await expect(prompt).toBeEditable()
  await expect(
    page.locator('input[max="200"]:not([type="range"])')
  ).toBeEnabled()
})
