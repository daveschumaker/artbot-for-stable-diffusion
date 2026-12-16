import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, Page, test } from '@playwright/test'
import { createTestImage, finishFixtureSetup, mockBackend } from './helpers'

const library = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures/library.json'), 'utf8')
)
const template = library.completed.find(
  (row: any) => !row.source_image && !row.upscaled && !row.control_type
)
const images = Array.from({ length: 175 }, (_, index) => ({
  ...template,
  id: index + 1,
  jobId: `pagination-${index + 1}`,
  parentJobId: `pagination-parent-${index + 1}`,
  timestamp: 1700000000000 + index,
  prompt: `pagination image ${index + 1}`,
  favorited: index % 3 === 0 || index === 1
}))
const newest = [...images].reverse()
const tiles = (page: Page) => page.locator('a[href^="/artbot/image/"]')
const jobIds = (page: Page) =>
  tiles(page).evaluateAll((links) =>
    links.map((link) => link.getAttribute('href')?.split('/').pop())
  )
const pagination = (page: Page) =>
  page.locator('ul[class*="PaginationWrapper"]').first()
const expectRows = async (page: Page, rows: typeof images) => {
  let observed: (string | undefined)[] = []
  await expect
    // Masonry groups the DOM by column. Compare page membership independently
    // of that layout, while still rejecting duplicates or missing records.
    .poll(async () => {
      observed = (await jobIds(page)).sort()
      return observed
    })
    .toEqual(rows.map((row) => row.jobId).sort())
  // Count the observation we asserted. A route's loading render can remove
  // the tiles between this assertion and a second independent DOM read.
  return observed
}
const showPage = async (page: Page, number: number, rows: typeof images) => {
  await pagination(page).getByText(String(number), { exact: true }).click()
  return expectRows(page, rows.slice((number - 1) * 50, number * 50))
}
const filter = async (page: Page, label: string) => {
  await page.getByTitle('Filter images', { exact: true }).click()
  await page.getByText(label, { exact: true }).click()
}
const favorite = (page: Page, jobId: string) =>
  page.evaluate(async (id) => {
    const row = await (window as any)._artbotDb.completed
      .where('jobId')
      .equals(id)
      .first()
    return row.favorited
  }, jobId)

test.beforeAll(async () => {
  const image = (await createTestImage()).toString('base64')
  for (const row of images) {
    row.base64String = image
    row.thumbnail = image
    row.width = 64
    row.height = 64
  }
})

test.beforeEach(async ({ page }) => {
  await mockBackend(page)
  await page.goto('/artbot/images')
  await page.waitForFunction(() =>
    Boolean((window as any)._artbotDb?.completed)
  )
  await page.evaluate(async (rows) => {
    await (window as any)._artbotDb.completed.bulkAdd(rows)
  }, images)
  await finishFixtureSetup(page)
  await page.reload()
  await expectRows(page, newest.slice(0, 50))
})

// Use separate pages so scrolling to the last tile in one layout cannot
// restore that scroll position during the other layout's first frame.
for (const { layout, viewport } of [
  { layout: 'layout', viewport: { width: 1280, height: 720 } },
  { layout: 'grid', viewport: { width: 390, height: 844 } }
]) {
  test(`the first gallery frame covers the viewport and keeps its tiles at ${viewport.width}px`, async ({
    page
  }) => {
    await page.addInitScript(() => {
      const observer = new MutationObserver(() => {
        const tiles = document.querySelectorAll('[data-gallery-index] img')
        if (!tiles.length) return
        observer.disconnect()
        ;(window as any).initialTiles = new Map(
          Array.from(tiles, (tile) => [tile, tile.getBoundingClientRect()])
        )
      })
      observer.observe(document, { childList: true, subtree: true })
    })

    await page.setViewportSize(viewport)
    await page.evaluate(
      (value) => localStorage.setItem('showLayout', value),
      layout
    )
    await page.reload()
    await expectRows(page, newest.slice(0, 50))
    const result = await page.evaluate(() => {
      const initial: Map<Element, DOMRect> = (window as any).initialTiles
      const visible = Array.from(
        document.querySelectorAll('[data-gallery-index] img')
      ).filter((tile) => tile.getBoundingClientRect().top < window.innerHeight)
      return {
        count: initial.size,
        visible: visible.length,
        shifted: visible.flatMap((tile) => {
          const before = initial.get(tile)
          const after = tile.getBoundingClientRect()
          if (
            before &&
            before.width > 0 &&
            before.height > 0 &&
            before.x === after.x &&
            before.y === after.y &&
            before.width === after.width &&
            before.height === after.height
          )
            return []
          return [
            { id: tile.id, before: before?.toJSON(), after: after.toJSON() }
          ]
        })
      }
    })
    expect(result.count).toBeLessThan(50)
    expect(result.visible).toBeGreaterThan(0)
    expect(result.shifted).toEqual([])
    const last = page.locator('[data-gallery-index="49"] img')
    await last.scrollIntoViewIfNeeded()
    await expect(last).toBeInViewport()
    await expect
      .poll(() => last.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(64)
  })
}

test('the first filter and layout menus work without another script download', async ({
  page
}) => {
  await finishFixtureSetup(page)
  await page.route('**/_next/static/chunks/*.js*', (route) => route.abort())
  await filter(page, 'Show favorited')
  const favorites = newest.filter((row) => row.favorited)
  await expectRows(page, favorites.slice(0, 50))

  await page.setViewportSize({ width: 1000, height: 800 })
  await expect(page.locator('.is_col')).toHaveCount(2)
  await page.setViewportSize({ width: 1201, height: 800 })
  await expect(page.locator('.is_col')).toHaveCount(4)
  await expectRows(page, favorites.slice(0, 50))

  await page.getByTitle('Change layout', { exact: true }).click()
  await page.getByText('Square Grid', { exact: true }).click()
  await expect(page.locator('.is_col')).toHaveCount(0)
  await expectRows(page, favorites.slice(0, 50))
})

test('selection spans pages without duplicates and ends on a filter change', async ({
  page
}) => {
  await page.getByTitle('Select Images', { exact: true }).click()
  const selectAll = page.getByText('[ select all ]', { exact: true })
  await selectAll.click()
  await selectAll.click()
  await expect(page.getByText('selected (50)', { exact: true })).toBeVisible()
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('[data-gallery-index="0"] img')).toHaveAttribute(
    'alt',
    newest[50].prompt
  )
  await selectAll.click()
  await expect(page.getByText('selected (100)', { exact: true })).toBeVisible()
  await page.locator('[data-gallery-index="0"] [tabindex="0"]').click()
  await expect(page.getByText('selected (99)', { exact: true })).toBeVisible()
  await filter(page, 'Show favorited')
  await expectRows(page, newest.filter((row) => row.favorited).slice(0, 50))
  await expect(selectAll).toHaveCount(0)
  await page.goBack()
  await expectRows(page, newest.slice(50, 100))
})

test('holding Enter or pressing Enter on Cancel keeps selected images', async ({
  page
}) => {
  await page.getByTitle('Select Images', { exact: true }).click()
  await page.locator('[data-gallery-index="0"] img').click()
  await page.keyboard.down('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog).toHaveAccessibleName('Delete image')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await dialog.getByRole('button', { name: 'Cancel' }).focus()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await page.reload()
  await expectRows(page, newest.slice(0, 50))
})

test('Enter and both delete buttons require a selection and share confirmation', async ({
  page
}) => {
  const toggle = page.getByTitle('Select Images', { exact: true })
  const dialog = page.getByRole('dialog')
  const remove = page.getByText('[ delete ]', { exact: true })
  await toggle.click()
  await remove.click()
  await page.getByText('DELETE?', { exact: true }).click()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await page.locator('[data-gallery-index="0"] img').click()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveAccessibleName('Delete image')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(remove).toHaveCount(0)

  await toggle.click()
  await page.locator('[data-gallery-index="0"] img').click()
  await page.locator('[data-gallery-index="1"] img').click()
  await remove.click()
  await expect(dialog).toHaveAccessibleName('Delete images')
  await dialog.getByRole('button', { name: 'Delete' }).click()
  await expectRows(page, newest.slice(2, 52))
  await expect(
    page.getByText('Showing 1 - 50 of 173', { exact: false })
  ).toBeVisible()
})

test('pagination visits every image once and preserves a partial last page on reload', async ({
  page
}) => {
  const seen = await expectRows(page, newest.slice(0, 50))
  for (const number of [2, 3, 4]) {
    seen.push(...(await showPage(page, number, newest)))
  }
  expect(new Set(seen).size).toBe(175)
  await pagination(page).locator('.tabler-icon-chevron-left').click()
  await expectRows(page, newest.slice(100, 150))
  await pagination(page).locator('.tabler-icon-chevron-right').click()
  await expectRows(page, newest.slice(150))
  await page.reload()
  await expectRows(page, newest.slice(150))
  expect(
    await page.evaluate(() => (window as any)._artbotDb.completed.count())
  ).toBe(175)
})

// Simulate losing the thumbnail cache while retaining filter metadata.
// These races need a real source read to delay or count after the reload.
async function loadWithSavedIndex(page: Page) {
  await filter(page, 'Show favorited')
  await expectRows(page, newest.filter((row) => row.favorited).slice(0, 50))
  await page.evaluate(() =>
    localStorage.removeItem('ArtBotGalleryThumbnails:v1')
  )
  await page.goto('/artbot/images')
  await expectRows(page, newest.slice(0, 50))
}

test('a slow filter keeps the current page visible and cannot replace a newer choice', async ({
  page
}) => {
  await loadWithSavedIndex(page)
  await page.evaluate(() => {
    const app = window as any
    const table = app._artbotDb.completed
    const bulkGet = table.bulkGet.bind(table)
    table.bulkGet = async (...args: unknown[]) => {
      table.bulkGet = bulkGet
      const rows = await bulkGet(...args)
      await new Promise<void>((resolve) => {
        app.releasePage = resolve
      })
      return rows
    }
  })
  await filter(page, 'Show favorited')
  await page.waitForFunction(() => Boolean((window as any).releasePage))
  const results = page.locator('[aria-busy]').filter({ has: tiles(page) })
  await expect(results).toHaveAttribute('aria-busy', 'true')
  await expect(results).toHaveAttribute('inert', '')
  await expect(results.locator('svg[class*="Spinner"]')).toHaveCount(0)
  await expect(page.getByText(/Showing 1 - 50 of 175/)).toBeVisible()
  await expectRows(page, newest.slice(0, 50))

  await filter(page, 'Show unfavorited')
  const unfavorited = newest.filter((row) => !row.favorited).slice(0, 50)
  await expectRows(page, unfavorited)
  await expect(results).toHaveAttribute('aria-busy', 'false')
  await expect(results).not.toHaveAttribute('inert', '')
  await page.evaluate(async () => {
    ;(window as any).releasePage()
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    )
  })
  await expectRows(page, unfavorited)
  await expect(
    page.getByText(/Showing 1 - 50 of 115 unfavorited/)
  ).toBeVisible()
})

test('a filter can finish before the router observes the history change', async ({
  page
}) => {
  await loadWithSavedIndex(page)
  await page.evaluate(() => {
    // Change the address bar immediately, but hold back Next's notification.
    const push = history.pushState
    history.pushState = function (_, title, url) {
      history.pushState = push
      History.prototype.pushState.call(history, history.state, title, url)
    }
    const app = window as any
    const table = app._artbotDb.completed
    const bulkGet = table.bulkGet.bind(table)
    app.filterReads = 0
    table.bulkGet = (...args: unknown[]) => {
      app.filterReads++
      return bulkGet(...args)
    }
  })

  await filter(page, 'Show favorited')
  const favorites = newest.filter((row) => row.favorited)
  await expectRows(page, favorites.slice(0, 50))
  expect(await page.evaluate(() => (window as any).filterReads)).toBe(1)
  await page.evaluate(() => history.replaceState(null, '', location.href))
  await showPage(page, 2, favorites)
  expect(await page.evaluate(() => (window as any).filterReads)).toBe(2)
  await page.goBack()
  await expectRows(page, favorites.slice(0, 50))
  await page.goForward()
  await expectRows(page, favorites.slice(50))
  // Both pages are now warm. History navigation needs no original records.
  expect(await page.evaluate(() => (window as any).filterReads)).toBe(2)
})

test('both layouts reuse tile links and replace only changed previews', async ({
  page
}) => {
  const first = page.locator('a[href="/artbot/image/pagination-175"] img')
  const favorites = newest.filter((row) => row.favorited)
  for (const layout of ['Dynamic Layout', 'Square Grid']) {
    await page.getByTitle('Change layout', { exact: true }).click()
    await page.getByText(layout, { exact: true }).click()
    const original = await first.elementHandle()
    const second = page.locator('[data-gallery-index="1"] a')
    const isFavorite = () =>
      second.evaluate(
        (node) =>
          getComputedStyle(node.parentElement!, '::after').backgroundImage !==
          'none'
      )
    expect(await isFavorite()).toBe(false)
    const link = await second.elementHandle()
    const preview = await second.locator('img').elementHandle()
    await filter(page, 'Show favorited')
    await expectRows(page, favorites.slice(0, 50))
    expect(await first.evaluate((img, saved) => img === saved, original)).toBe(
      true
    )
    expect(await second.evaluate((node, saved) => node === saved, link)).toBe(
      true
    )
    await expect(second).toHaveAttribute(
      'href',
      '/artbot/image/' + favorites[1].jobId
    )
    await expect(second.locator('img')).toHaveAttribute(
      'alt',
      favorites[1].prompt
    )
    expect(await isFavorite()).toBe(true)
    expect(
      await second
        .locator('img')
        .evaluate((img, saved) => img === saved, preview)
    ).toBe(false)
    await page.goBack()
    await expectRows(page, newest.slice(0, 50))
    expect(await isFavorite()).toBe(false)
  }
})

test('gallery reloads read only thumbnails and repair individual misses', async ({
  page
}) => {
  const favorites = newest.filter((row) => row.favorited)
  await filter(page, 'Show favorited')
  await expectRows(page, favorites.slice(0, 50))
  // Count reads from the application DB before the gallery mounts.
  await page.addInitScript(() => {
    const reads = {
      rows: 0,
      scans: 0,
      counts: 0,
      snapshots: 0,
      thumbnails: 0,
      ranges: 0
    }
    ;(window as any).galleryReads = reads
    for (const proto of [IDBObjectStore.prototype, IDBIndex.prototype]) {
      for (const name of [
        'get',
        'getAll',
        'getAllRecords',
        'openCursor',
        'count'
      ]) {
        const original = (proto as any)[name]
        if (!original) continue
        ;(proto as any)[name] = function (...args: unknown[]) {
          const store = (this.objectStore ?? this).name
          if (store === 'tiles' && name === 'get') reads.thumbnails++
          if (store === 'tiles' && name === 'getAll') reads.ranges++
          if (store === 'snapshots' && name === 'get') reads.snapshots++
          if (store === 'completed') {
            if (name === 'get') reads.rows++
            else if (name === 'count') reads.counts++
            else reads.scans++
          }
          return original.apply(this, args)
        }
      }
    }
  })
  await page.reload()
  await expectRows(page, favorites.slice(0, 50))
  const reads = () => page.evaluate(() => (window as any).galleryReads)
  expect(await reads()).toEqual({
    rows: 0,
    scans: 0,
    counts: 1,
    thumbnails: 50,
    ranges: 0,
    snapshots: 1
  })

  await page.goto('/artbot/images')
  await expectRows(page, newest.slice(0, 50))
  const before = await reads()
  expect(before).toEqual({
    rows: 0,
    scans: 0,
    counts: 1,
    snapshots: 0,
    thumbnails: 0,
    ranges: 1
  })
  await page.getByTitle('Filter images', { exact: true }).click()
  await expect.poll(async () => (await reads()).snapshots).toBe(1)
  expect(await reads()).toEqual({ ...before, snapshots: 1 })
  await page.getByText('Show favorited', { exact: true }).click()
  await expectRows(page, favorites.slice(0, 50))
  expect(await reads()).toEqual({
    ...before,
    // 17 of the 50 favorites already appear on the unfiltered page.
    thumbnails: before.thumbnails + 33,
    snapshots: 1
  })

  // Edit the source away from the gallery, so no mounted reader can
  // refresh its cached copy before this direct visit.
  await page.goto('/artbot/create')
  await page.getByRole('button', { name: 'Filter image queue' }).waitFor()
  await page.evaluate(async (id) => {
    await (window as any)._artbotDb.completed.update(id, {
      prompt: 'revised prompt'
    })
  }, newest[0].id)
  await page.goto('/artbot/images')
  await expectRows(page, newest.slice(0, 50))
  await expect(page.locator('[data-gallery-index="0"] img')).toHaveAttribute(
    'alt',
    'revised prompt'
  )
  expect(await reads()).toEqual({ ...before, rows: 1 })
})

test('a filtered gallery follows additions, favorites and deletions in another tab', async ({
  page,
  context
}) => {
  const favorites = newest.filter((row) => row.favorited)
  await filter(page, 'Show favorited')
  await expectRows(page, favorites.slice(0, 50))
  const other = await context.newPage()
  await mockBackend(other)
  await other.goto('/artbot/images')
  await other.waitForFunction(() =>
    Boolean((window as any)._artbotDb?.completed)
  )
  const added = {
    ...newest[0],
    id: 176,
    jobId: 'new-result',
    timestamp: newest[0].timestamp + 1,
    favorited: true
  }
  await other.evaluate(async (row) => {
    await (window as any)._artbotDb.completed.add(row)
  }, added)
  await expectRows(page, [added, ...favorites.slice(0, 49)])
  await other.evaluate(async (id) => {
    await (window as any)._artbotDb.completed.update(id, { favorited: false })
  }, added.id)
  await expectRows(page, favorites.slice(0, 50))
  await other.evaluate(async (id) => {
    await (window as any)._artbotDb.completed.delete(id)
  }, favorites[0].id)
  await expectRows(page, favorites.slice(1, 51))
  await other.close()
})

test('favorites persist and both filtered galleries paginate after a last-page filter change', async ({
  page
}) => {
  const favorites = newest.filter((row) => row.favorited)
  const others = newest.filter((row) => !row.favorited)
  expect(favorites).toHaveLength(60)
  expect(others).toHaveLength(115)
  await showPage(page, 4, newest)
  await filter(page, 'Show favorited')
  await expectRows(page, favorites.slice(0, 50))
  await showPage(page, 2, favorites)
  const selected = favorites[50]
  const remaining = favorites.filter((row) => row.jobId !== selected.jobId)
  await page
    .locator(`a[href="/artbot/image/${selected.jobId}"]`)
    .first()
    .click()
  const modalHeart = page.locator('#image-modal .tabler-icon-heart').first()
  await expect(modalHeart).toBeVisible()
  await modalHeart.click()
  await expect.poll(() => favorite(page, selected.jobId)).toBe(false)
  await page.reload()
  await expectRows(page, remaining.slice(50))
  expect(await favorite(page, selected.jobId)).toBe(false)
  await page.goto('/artbot/images?filter=favorited')
  await expectRows(page, remaining.slice(0, 50))
  await showPage(page, 2, remaining)
  await page.goto(`/artbot/image/${selected.jobId}`)
  await expect(page.locator('.tabler-icon-heart').first()).toBeVisible()
  await page.locator('.tabler-icon-heart').first().click()
  await expect.poll(() => favorite(page, selected.jobId)).toBe(true)
  await page.goto('/artbot/images?filter=favorited&offset=50')
  await expectRows(page, favorites.slice(50))
  await filter(page, 'Show unfavorited')
  await expectRows(page, others.slice(0, 50))
  await showPage(page, 2, others)
  await showPage(page, 3, others)
  await page.reload()
  await expectRows(page, others.slice(100))
})
