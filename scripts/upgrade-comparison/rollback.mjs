import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, writeFile, cp } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import {
  assertClosed,
  assertCompatible,
  treeHash
} from '../browser-profile/storage.mjs'
import {
  startReplayNetwork,
  openProbe,
  ORIGIN
} from '../browser-profile/network.mjs'
import { auditStorage } from '../browser-profile/audit.mjs'
import { createHorde } from './horde.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
if (!process.argv[2])
  throw new Error(
    'Pass the comparison report whose candidate completed the ten-image batch'
  )
const sourceReport = JSON.parse(
  await readFile(path.resolve(process.argv[2]), 'utf8')
)
const source = sourceReport.lanes.candidate
assert.equal(
  source.status,
  'passed',
  'Candidate comparison must pass before rollback'
)
assert.equal(
  source.batch.rows.length,
  10,
  'Expected ten newly generated images'
)
const profile = path.resolve(source.profile, 'profile')
assert.ok(
  profile.startsWith(path.join(repo, '__local_db/browser-profiles/runs/')),
  'Only managed test profiles can be used'
)
const manifest = JSON.parse(
  await readFile(path.join(source.profile, 'source.json'), 'utf8')
)
await assertCompatible(manifest, process.env.ARTBOT_PROFILE_CHROMIUM)
await assertClosed(profile)
process.umask(0o077)
const out = path.join(
  repo,
  '__local_db/upgrade-comparison/results',
  `rollback-${new Date().toISOString().replace(/[:.]/g, '-')}`
)
await mkdir(out, { recursive: true })
const sourceHash = await treeHash(profile)
await cp(profile, path.join(out, 'profile'), { recursive: true })
const net = await startReplayNetwork({
  certDir: path.join(repo, '__local_db/browser-profiles/tls'),
  target: 'http://127.0.0.1:3297'
})
let context
const result = {
  sourceReport: path.resolve(process.argv[2]),
  sourceProfileSha256: sourceHash,
  target: 'control on port 3297'
}
try {
  context = await chromium.launchPersistentContext(path.join(out, 'profile'), {
    executablePath: process.env.ARTBOT_PROFILE_CHROMIUM,
    channel: 'chromium',
    headless: true,
    ...net.launchOptions
  })
  await createHorde().install(context)
  let page = await openProbe(context, net)
  const before = await auditStorage(page, { recordDigests: true })
  // comparison-job-10 for single-image requests, generation-1-9 for a batch.
  const newest = source.batch.rows
    .map((row) => row.jobId)
    .sort()
    .at(-1)
  result.opened = newest
  if (source.batch.rows.some((row) => row.hordeRequestId)) {
    // An upgrade and immediate rollback of active cards. Deliberately exercise
    // the old reader before its normal long-idle Done-card cleanup can run.
    await page.evaluate(() =>
      localStorage.setItem(
        'ArtBotLastActive',
        String(Math.floor(Date.now() / 1000))
      )
    )
    // The six legacy error cards precede the generated images in the virtual list.
    await page.setViewportSize({ width: 1440, height: 5000 })
    await page.goto(ORIGIN + '/artbot/pending')
    const prompt = 'a cat wearing sunglasses, regression comparison'
    const card = page
      .locator('[class*="PendingItemWrapper"]')
      .filter({ has: page.getByAltText(prompt, { exact: true }) })
      .first()
    await card.getByAltText(prompt, { exact: true }).click()
    await expect
      .poll(() =>
        page.locator('#image-modal img').evaluateAll(async (images) => {
          const records = await window._artbotDb.completed
            .filter(
              (r) =>
                r.prompt === 'a cat wearing sunglasses, regression comparison'
            )
            .toArray()
          return images.some(
            (img) =>
              img.naturalWidth > 0 &&
              records.some((r) => img.src.endsWith(',' + r.base64String))
          )
        })
      )
      .toBe(true)
    await page.keyboard.press('Escape')
    await card.getByTitle('Copy and re-edit prompt').click()
    await expect(page).toHaveURL(/create\?edit=true/)
    await expect(page.getByPlaceholder('Describe your image')).toHaveValue(
      prompt
    )
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const copied = (
            await window._artbotDb.settings
              .where({ name: 'promptInput' })
              .first()
          )?.setting
          const images = await window._artbotDb.completed
            .filter(
              (r) =>
                r.prompt === 'a cat wearing sunglasses, regression comparison'
            )
            .toArray()
          return images.some(
            (r) =>
              String(r.seed) === String(copied?.seed) &&
              r.seed &&
              r.prompt === copied?.prompt
          )
        })
      )
      .toBeTruthy()
    result.pendingPreviewAndCopy = 'passed'
  }
  await page.goto(`${ORIGIN}/artbot/image/${encodeURIComponent(newest)}`)
  await expect
    .poll(
      () =>
        page
          .getByAltText('a cat wearing sunglasses, regression comparison')
          .first()
          .evaluate((i) => i.naturalWidth),
      { timeout: 15000 }
    )
    .toBeGreaterThan(0)
  await page.goto(`${ORIGIN}/artbot/images`)
  await expect(page.locator('a[href*="/artbot/image/"]').first()).toBeVisible()
  await page.close()
  page = await openProbe(context, net)
  const after = await auditStorage(page, { recordDigests: true })
  assert.deepEqual(
    after.databases.map((d) => [d.name, d.version]),
    before.databases.map((d) => [d.name, d.version])
  )
  const store = (a) =>
    a.databases
      .find((d) => d.name === 'imageHorde')
      .stores.find((s) => s.name === 'completed')
  const expectedCount = (source.initialCompleted ?? 43) + 10
  assert.equal(store(before).rows, expectedCount)
  assert.equal(
    store(after).sha256,
    store(before).sha256,
    'Rollback changed saved image bytes'
  )
  result.completed = expectedCount
  result.status = 'passed'
  await writeFile(
    path.join(out, 'before.json'),
    JSON.stringify(before, null, 2)
  )
  await writeFile(path.join(out, 'after.json'), JSON.stringify(after, null, 2))
} catch (e) {
  result.status = 'failed'
  result.failure = e.stack
} finally {
  await context?.close()
  await net.close()
  assert.equal(
    await treeHash(profile),
    sourceHash,
    'Rollback changed source candidate profile'
  )
  await writeFile(
    path.join(out, 'report.json'),
    JSON.stringify(result, null, 2)
  )
}
console.log(`Rollback ${result.status}. Report: ${out}/report.json`)
if (result.status !== 'passed') process.exitCode = 1
