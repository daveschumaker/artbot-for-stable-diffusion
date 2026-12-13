import { backupEntries, selectBackupFile, chooseRestoreFiles } from './backupUi'
import { expect, test as base } from '@playwright/test'
import {
  mockBackend,
  finishFixtureSetup,
  createTestImage,
  trackPageErrors
} from './helpers'

// Exercise disk-backed Blob storage, as in an installed app. This WebKit
// revision cannot reliably store Blob files in ephemeral browser contexts.
const test = base.extend({
  context: async ({ playwright, browserName, baseURL }, runTest, info) => {
    const context = await playwright[browserName].launchPersistentContext(
      info.outputPath('profile'),
      { headless: true, baseURL }
    )
    try {
      await runTest(context)
    } finally {
      await context.close()
    }
  }
})

test('ordinary startup renders Create before hydration and preserves typing without recovery UI', async ({
  page
}) => {
  const errors = trackPageErrors(page)
  await mockBackend(page)
  // Hold hydration so a transient server-rendered message cannot escape detection.
  let release!: () => void
  const ready = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/*.js*', async (route) => {
    await ready
    await route.fallback()
  })
  await page.goto('/artbot/create', { waitUntil: 'commit' })
  try {
    await expect(page.locator('header').getByText('ArtBot')).toBeVisible()
    await expect(
      page.getByRole('heading', { name: 'Create a new image' })
    ).toBeVisible()
    const prompt = page.getByPlaceholder('Describe your image')
    await expect(prompt).toBeVisible()
    await expect(prompt).toBeEditable()
    await prompt.fill('river at dawn')
    await prompt.press('ArrowLeft')
    expect(await page.evaluate(() => !!(window as any)._artbotDb)).toBe(false)
    const count = page.locator('input[max="200"]:not([type="range"])')
    await expect(count).toBeVisible()
    await expect(count).toBeDisabled()
    await expect(page.getByText('Image queue', { exact: true })).toBeVisible()
    await expect(page.getByTitle('Create new image').first()).toBeDisabled()
    await expect(page.getByRole('status')).toHaveCount(0)
  } finally {
    release()
  }
  await expect(page.getByTitle('Create new image').first()).toBeEnabled({
    timeout: 30000
  })
  const prompt = page.getByPlaceholder('Describe your image')
  await expect(prompt).toHaveValue('river at dawn')
  await expect(prompt).toBeFocused()
  expect(
    await prompt.evaluate((field: HTMLTextAreaElement) => field.selectionStart)
  ).toBe('river at daw'.length)
  await page.waitForFunction(async () => {
    const settings = (window as any)._artbotDb.settings
    const row = await settings.where('name').equals('promptInput').first()
    return row?.setting.prompt === 'river at dawn'
  })
  expect(errors).toEqual([])
})

test('public content and library page headings render with scripts blocked', async ({
  page
}) => {
  await mockBackend(page)
  await page.route('**/*.js*', (route) => route.abort())
  await page.goto('/artbot/')
  await expect(
    page.getByRole('heading', { name: /Welcome to ArtBot/ })
  ).toBeVisible()
  await page.goto('/artbot/settings')
  await expect(
    page.getByRole('navigation', { name: 'Settings sections' })
  ).toBeVisible()
  await page.goto('/artbot/info')
  await expect(
    page.getByRole('link', { name: 'Model details', exact: true }).first()
  ).toBeVisible()
  await page.goto('/artbot/images')
  await expect(page.getByRole('heading', { name: 'Your images' })).toBeVisible()
  await page.goto('/artbot/pending')
  await expect(page.getByRole('heading', { name: 'Image queue' })).toBeVisible()
})

test('failed preference recovery keeps Create closed until a successful retry', async ({
  page
}) => {
  await mockBackend(page)
  await page.addInitScript(() => {
    if (sessionStorage.getItem('interrupted')) return
    sessionStorage.setItem('interrupted', 'yes')
    localStorage.setItem('ArtBotLibrarySelection:transition', 'invalid')
  })
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/*.js*', async (route) => {
    await held
    await route.fallback()
  })
  try {
    await page.goto('/artbot/create', { waitUntil: 'commit' })
    await expect(page.getByPlaceholder('Describe your image')).toBeDisabled()
  } finally {
    release()
  }
  const retry = page.getByRole('button', { name: 'Try again' })
  await expect(retry).toBeVisible({ timeout: 30000 })
  const prompt = page.getByPlaceholder('Describe your image')
  await expect(prompt).toHaveCount(0)
  await page.evaluate(() =>
    localStorage.removeItem('ArtBotLibrarySelection:transition')
  )
  await retry.click()
  await expect(page.getByTitle('Create new image').first()).toBeEnabled({
    timeout: 30000
  })
  await expect(prompt).toBeEditable()
})

for (const committed of [false, true]) {
  test(`startup repairs ${
    committed ? 'committed' : 'uncommitted'
  } library preferences before rendering`, async ({ page }) => {
    const errors = trackPageErrors(page)
    await mockBackend(page)
    await page.goto('/artbot/settings?panel=import-export')
    await page.waitForFunction(() => !!(window as any)._artbotDb)
    await finishFixtureSetup(page)
    // The application opens its catalog in a mounted Settings effect. Merely
    // loading the database module does not mean that upgrade has committed.
    await page
      .getByRole('button', { name: 'Prepare backup', exact: true })
      .waitFor()
    await page.waitForFunction(async () =>
      (await indexedDB.databases()).some(
        (database) =>
          database.name === 'ArtBotBackupCatalog' &&
          (database.version || 0) >= 20
      )
    )
    await page.evaluate(async (committed) => {
      const db: IDBDatabase = await new Promise((resolve, reject) => {
        const request = indexedDB.open('ArtBotBackupCatalog')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const after = {
        name: 'imageHorde',
        generation: 'test-recovery',
        jobsPaused: true
      }
      const values = ['before', 'after'].map((id) => ({
        id,
        value: {
          appConfig: {
            v: '1',
            theme: id === 'before' ? 'light' : 'dark',
            sentinel: id
          },
          localPreferences: {
            controlnetPageInput: `${id}-source`,
            CanvasSettings: JSON.stringify({ brushSize: 42 })
          }
        }
      }))
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('preferences', 'readwrite')
        values.forEach((value) => tx.objectStore('preferences').put(value))
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
      db.close()
      localStorage.setItem(
        'ArtBotLibrarySelection:transition',
        JSON.stringify({
          before: null,
          after,
          catalog: 'ArtBotBackupCatalog',
          beforeSnapshot: 'before',
          afterSnapshot: 'after'
        })
      )
      if (committed)
        localStorage.setItem('ArtBotLibrarySelection', JSON.stringify(after))
      localStorage.setItem(
        'appConfig',
        JSON.stringify({ v: '1', theme: 'system', sentinel: 'partial' })
      )
      localStorage.removeItem('controlnetPageInput')
    }, committed)
    await page.reload()
    await expect(
      page.getByRole('button', { name: 'Prepare backup', exact: true })
    ).toBeVisible()
    const restored = await page.evaluate(() => ({
      config: JSON.parse(localStorage.getItem('appConfig')!),
      source: localStorage.getItem('controlnetPageInput'),
      journal: localStorage.getItem('ArtBotLibrarySelection:transition')
    }))
    expect(restored.config.sentinel).toBe(committed ? 'after' : 'before')
    expect(restored.source).toBe(`${committed ? 'after' : 'before'}-source`)
    expect(restored.journal).toBeNull()
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      committed ? 'dark' : 'light'
    )
    expect(errors).toEqual([])
  })
}

test('a saved 3 MB input restores within native localStorage quota, survives reopen, and rolls back', async ({
  page
}, info) => {
  test.setTimeout(180000)
  const errors = trackPageErrors(page)
  await mockBackend(page)
  await page.goto('/artbot/settings?panel=import-export')
  await page.waitForFunction(() => !!(window as any)._artbotDb)
  const image = (await createTestImage()).toString('base64')
  await page.evaluate(async (base64String) => {
    await (window as any)._artbotDb.completed.add({
      jobId: 'large-pref-image',
      prompt: 'keep this image',
      base64String,
      thumbnail: base64String,
      timestamp: Date.now()
    })
    localStorage.setItem(
      'controlnetPageInput',
      JSON.stringify({ source_image: 'x'.repeat(3 * 1024 * 1024) })
    )
    localStorage.setItem('showLayout', 'grid')
  }, image)
  await finishFixtureSetup(page)
  await page.reload()
  await page
    .getByRole('button', { name: 'Prepare backup', exact: true })
    .click()
  await expect(
    page.getByText('Prepared locally.', { exact: false })
  ).toBeVisible({ timeout: 60000 })
  const labels = await backupEntries(page).evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute('data-backup-file-label')!)
  )
  const paths: string[] = []
  for (let i = 0; i < labels.length; i++) {
    const save = await selectBackupFile(page, labels[i])
    const downloading = page.waitForEvent('download')
    await save.click()
    const download = await downloading
    const file = info.outputPath(download.suggestedFilename())
    await download.saveAs(file)
    paths.push(file)
  }
  await page.evaluate(() => localStorage.setItem('showLayout', 'layout'))
  await chooseRestoreFiles(page, paths)
  await page
    .getByRole('button', { name: 'Restore library', exact: true })
    .click()
  await expect(
    page.getByText('ArtBot database imported!', { exact: false })
  ).toBeVisible({ timeout: 60000 })
  expect(
    await page.evaluate(
      () => localStorage.getItem('ArtBotLibrarySelection')!.length
    )
  ).toBeLessThan(2000)
  expect(
    await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('controlnetPageInput')!).source_image
          .length
    )
  ).toBe(3 * 1024 * 1024)
  expect(await page.evaluate(() => localStorage.getItem('showLayout'))).toBe(
    'grid'
  )
  await page.reload()
  await expect(
    page.getByRole('button', { name: 'Return to previous library' })
  ).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('showLayout'))).toBe(
    'grid'
  )
  await Promise.all([
    page.waitForEvent('domcontentloaded'),
    page.getByRole('button', { name: 'Return to previous library' }).click()
  ])
  await page.waitForFunction(
    () => (window as any)._artbotDb?.name === 'imageHorde'
  )
  expect(await page.evaluate(() => localStorage.getItem('showLayout'))).toBe(
    'layout'
  )
  expect(
    await page.evaluate(() => (window as any)._artbotDb.completed.count())
  ).toBe(1)
  expect(errors).toEqual([])
})
