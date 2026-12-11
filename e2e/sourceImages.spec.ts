/**
 * Feeds existing images into the app through its real UI, with the AI Horde
 * mocked: file upload, URL import, mask drawing, ControlNet and interrogation.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, Page, test } from '@playwright/test'
import sharp from 'sharp'
import {
  CAPTION,
  chooseStandardModel,
  createTestImage,
  expectNoCrash,
  mockBackend,
  trackPageErrors
} from './helpers'

const library = JSON.parse(
  readFileSync(path.join(__dirname, 'fixtures/library.json'), 'utf8')
)
const savedImage = library.completed.find(
  (image: any) => image.fixtureName === 'model-deliberate'
)

const decode = (base64: string) => sharp(Buffer.from(base64, 'base64'))

const upload = async (
  page: Page,
  format: 'png' | 'jpeg' | 'webp' = 'png',
  width = 256,
  height = 256
) => {
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: `source.${format}`,
      mimeType: `image/${format}`,
      buffer: await createTestImage(format, width, height)
    })
}

const importFromUrl = async (page: Page) => {
  await page
    .locator('input[name="img-url"]')
    .fill('https://example.test/a.webp')
  await page.getByTitle('Upload image from URL').click()
}

const submit = async (page: Page) => {
  await page.getByPlaceholder('Describe your image').fill('a test prompt')
  await page.getByTitle('Create new image').first().click()
}

const expectSubmission = async (horde: { submissions: any[] }) => {
  await expect.poll(() => horde.submissions.length, { timeout: 10000 }).toBe(1)
  return horde.submissions[0]
}

const openPage = async (page: Page, url: string) => {
  await page.goto(url)
  await page.waitForLoadState('networkidle')
  await chooseStandardModel(page)
}

const openImg2Img = (page: Page) =>
  openPage(page, '/artbot/create?panel=img2img')

const seedSavedImage = async (page: Page, image = savedImage) => {
  await page.goto('/artbot/images')
  await page.waitForFunction(() =>
    Boolean((window as any)._artbotDb?.completed)
  )
  await page.evaluate(
    (row) => (window as any)._artbotDb.completed.add(row),
    image
  )
  await page.goto(`/artbot/image/${image.jobId}`)
  await page.getByAltText(image.prompt).first().waitFor()
}

const chooseMenuItem = async (page: Page, name: string) => {
  await page.locator('.szh-menu-button').first().click()
  await page.getByRole('menuitem', { name }).click()
}

for (const format of ['png', 'jpeg', 'webp'] as const) {
  test(`img2img accepts an uploaded ${format}`, async ({ page }) => {
    const errors = trackPageErrors(page)
    const horde = await mockBackend(page)
    await openImg2Img(page)

    await upload(page, format)
    await expect(
      page.getByRole('button', { name: 'Use Inpaint' })
    ).toBeVisible()
    await submit(page)

    const request = await expectSubmission(horde)
    const metadata = await decode(request.source_image).metadata()
    expect(request.source_processing).toBe('img2img')
    expect(metadata.width).toBe(256)
    expect(metadata.height).toBe(256)
    expect(request.params).toMatchObject({ width: 256, height: 256 })
    expect(request.params.denoising_strength).toBeGreaterThan(0)
    expect(errors).toEqual([])
  })
}

test('an upload is cropped to multiples of 64', async ({ page }) => {
  const horde = await mockBackend(page)
  await openImg2Img(page)

  await upload(page, 'png', 300, 200)
  await expect(page.getByRole('button', { name: 'Use Inpaint' })).toBeVisible()
  await submit(page)

  const request = await expectSubmission(horde)
  const metadata = await decode(request.source_image).metadata()
  expect(metadata.width).toBe(256)
  expect(metadata.height).toBe(192)
  expect(request.params).toMatchObject({ width: 256, height: 192 })
})

test('img2img imports an image from a URL', async ({ page }) => {
  const errors = trackPageErrors(page)
  const horde = await mockBackend(page)
  await openImg2Img(page)

  await importFromUrl(page)
  await expect(page.getByRole('button', { name: 'Use Inpaint' })).toBeVisible()
  await submit(page)

  const request = await expectSubmission(horde)
  expect(horde.urlImports).toEqual([
    { imageUrl: 'https://example.test/a.webp' }
  ])
  expect(request.source_processing).toBe('img2img')
  expect((await decode(request.source_image).metadata()).width).toBe(64)
  expect(errors).toEqual([])
})

test('a mask drawn on the canvas is sent for inpainting', async ({ page }) => {
  const errors = trackPageErrors(page)
  const horde = await mockBackend(page)
  await openImg2Img(page)

  await upload(page)
  await page.getByRole('button', { name: 'Use Inpaint' }).click()

  const canvas = page.locator('#canvas_mask')
  await expect(canvas).toBeVisible()
  const box = (await canvas.boundingBox())!
  await page.mouse.move(box.x + box.width / 4, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + (box.width * 3) / 4, box.y + box.height / 2, {
    steps: 10
  })
  await page.mouse.up()

  await submit(page)

  const request = await expectSubmission(horde)
  expect(request.source_processing).toBe('inpainting')
  expect(request.source_image).toBeTruthy()

  const { channels } = await decode(request.source_mask).stats()
  expect(channels[0].min).toBeLessThan(50)
  expect(channels[0].max).toBeGreaterThan(200)
  expect(errors).toEqual([])
})

const savedInput = (page: Page) =>
  page.evaluate(async () => {
    const row = await (window as any)._artbotDb.settings
      .where({ name: 'promptInput' })
      .first()
    return row?.setting
  })

const drawMask = async (page: Page, relativeY = 0.5) => {
  const canvas = page.locator('#canvas_mask')
  await expect(canvas).toBeVisible()
  await canvas.scrollIntoViewIfNeeded()
  const box = (await canvas.boundingBox())!
  const y = box.y + box.height * relativeY
  await page.mouse.move(box.x + box.width / 4, y)
  await page.mouse.down()
  await page.mouse.move(box.x + (box.width * 3) / 4, y, {
    steps: 10
  })
  await page.mouse.up()
}

// The create page restores saved input on every load.
const reloadCreatePage = async (page: Page) => {
  await page.goto('/artbot/create')
  await page.waitForLoadState('networkidle')
  // Saved input is written 350ms after a change.
  await page.waitForTimeout(1000)
}

test('only the open inpainting editor exports a mask after a stroke', async ({
  page
}) => {
  const horde = await mockBackend(page)
  await openImg2Img(page)
  await upload(page)
  await page.getByRole('button', { name: 'Use Inpaint' }).click()
  const mask = page.locator('#canvas_mask')
  const ready = () => expect(mask).toHaveJSProperty('width', 256)
  await ready()
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toDataURL
    ;(window as any).maskExports = 0
    HTMLCanvasElement.prototype.toDataURL = function (type, quality) {
      if (!this.isConnected && this.width === 256 && type === 'image/png') {
        ;(window as any).maskExports++
      }
      return encode.call(this, type, quality)
    }
  })
  const exports = () => page.evaluate(() => (window as any).maskExports)
  for (let i = 0; i < 2; i++) {
    await page.getByText('Image-to-image', { exact: true }).last().click()
    await expect(mask).toHaveCount(0)
    await page.getByText('Inpainting', { exact: true }).last().click()
    await ready()
  }
  await page.getByPlaceholder('Describe your image').click()
  await mask.click()
  expect(await exports()).toBe(0)
  await drawMask(page)
  expect(await exports()).toBe(1)
  const centerAlpha = () =>
    mask.evaluate(
      (node: HTMLCanvasElement) =>
        node.getContext('2d')!.getImageData(128, 128, 1, 1).data[3]
    )
  await page.locator('.tabler-icon-arrow-back-up').click()
  await expect.poll(centerAlpha).toBe(0)
  expect(await exports()).toBe(2)
  await page.locator('.tabler-icon-arrow-forward-up').click()
  await expect.poll(centerAlpha).toBe(255)
  expect(await exports()).toBe(3)
  await submit(page)
  const request = await expectSubmission(horde)
  expect(request.source_processing).toBe('inpainting')
  const { data, info } = await decode(request.source_mask)
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true })
  expect([info.width, info.height]).toEqual([256, 256])
  expect(data[(128 * info.width + 128) * info.channels]).toBe(255)
  expect(data[(32 * info.width + 32) * info.channels]).toBe(0)
})

for (const direction of ['left', 'top'] as const) {
  test(`outpainting keeps the ${direction} edge aligned through edits and history`, async ({
    page
  }) => {
    const horde = await mockBackend(page)
    await openImg2Img(page)
    await upload(page)
    await page.getByRole('button', { name: 'Use Inpaint' }).click()
    const canvas = page.locator('#canvas_mask')
    await expect(canvas).toHaveJSProperty('width', 256)
    await drawMask(page)
    const editor = page.locator('#canvas-wrapper').locator('..')
    await editor.locator('.tabler-icon-settings').click()
    await page.getByText('Outpainting options', { exact: true }).click()
    await editor
      .locator(`.tabler-icon-arrow-${direction === 'top' ? 'up' : 'left'}`)
      .click()

    const dx = direction === 'left' ? 64 : 0
    const dy = direction === 'top' ? 64 : 0
    const width = 256 + dx
    const height = 256 + dy
    const oldStroke = { x: 80 + dx, y: 128 + dy }
    const alpha = (x: number, y: number) =>
      canvas.evaluate(
        (node: HTMLCanvasElement, p) =>
          node.getContext('2d')!.getImageData(p.x, p.y, 1, 1).data[3],
        { x, y }
      )
    await editor.locator('.tabler-icon-arrow-back-up').click()
    await expect.poll(() => alpha(oldStroke.x, oldStroke.y)).toBe(0)
    expect(await alpha(16, 16)).toBe(255)
    await editor.locator('.tabler-icon-arrow-forward-up').click()
    await expect.poll(() => alpha(oldStroke.x, oldStroke.y)).toBe(255)
    await drawMask(page, 0.75)
    await submit(page)
    const request = await expectSubmission(horde)
    expect(request.source_processing).toBe('inpainting')
    expect(await decode(request.source_image).metadata()).toMatchObject({
      width,
      height
    })
    const { data, info } = await decode(request.source_mask)
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect(info).toMatchObject({ width, height })
    const pixel = (x: number, y: number) =>
      data[(y * width + x) * info.channels]
    expect(pixel(16, 16)).toBe(255)
    expect(pixel(oldStroke.x, oldStroke.y)).toBe(255)
    expect(pixel(width / 2, height * 0.75)).toBe(255)
    expect(pixel(96, 96)).toBe(0)
  })
}

test('saved img2img input is unchanged when the create page loads', async ({
  page
}) => {
  const errors = trackPageErrors(page)
  const horde = await mockBackend(page)
  await openImg2Img(page)
  await upload(page)
  await page.getByPlaceholder('Describe your image').fill('a test prompt')
  // Reading the file and resizing it can finish after the prompt's save.
  // Wait for both parts of the input before taking the pre-reload snapshot.
  await expect
    .poll(async () => {
      const input = await savedInput(page)
      return {
        prompt: input?.prompt,
        processing: input?.source_processing,
        hasSource: Boolean(input?.source_image)
      }
    })
    .toEqual({
      prompt: 'a test prompt',
      processing: 'img2img',
      hasSource: true
    })
  const before = await savedInput(page)
  expect(before.source_processing).toBe('img2img')
  expect(before.source_image).toBeTruthy()

  await reloadCreatePage(page)

  expect(await savedInput(page)).toEqual(before)
  await page.getByTitle('Create new image').first().click()
  const request = await expectSubmission(horde)
  expect(request.source_processing).toBe('img2img')
  expect(request.source_mask).toBeUndefined()
  expect(errors).toEqual([])
})

test('a drawn inpainting mask is unchanged when the create page loads', async ({
  page
}) => {
  const errors = trackPageErrors(page)
  const horde = await mockBackend(page)
  await openImg2Img(page)
  await upload(page)
  await page.getByRole('button', { name: 'Use Inpaint' }).click()
  await drawMask(page)
  await page.getByPlaceholder('Describe your image').fill('a test prompt')
  // A drawn mask is saved as source_mask. maskData stays empty.
  await expect
    .poll(async () => (await savedInput(page))?.source_mask)
    .toBeTruthy()
  await expect
    .poll(async () => (await savedInput(page))?.prompt)
    .toBe('a test prompt')
  const before = await savedInput(page)
  expect(before.maskData).toBe('')

  await reloadCreatePage(page)

  // The page marks input with a mask as inpainting. Nothing else changes.
  expect(await savedInput(page)).toEqual({
    ...before,
    source_processing: 'inpainting'
  })
  await page.getByTitle('Create new image').first().click()
  const request = await expectSubmission(horde)
  expect(request.source_processing).toBe('inpainting')
  const { channels } = await decode(request.source_mask).stats()
  expect(channels[0].min).toBeLessThan(50)
  expect(channels[0].max).toBeGreaterThan(200)
  expect(errors).toEqual([])
})

test('ControlNet sends an uploaded image and control type', async ({
  page
}) => {
  const errors = trackPageErrors(page)
  const horde = await mockBackend(page)
  await openPage(page, '/artbot/controlnet')

  await upload(page)
  await expect(
    page.getByRole('button', { name: 'Remove image?' })
  ).toBeVisible()
  await submit(page)

  const request = await expectSubmission(horde)
  expect(request.params.control_type).toBe('canny')
  expect(request.params.sampler_name).toBeUndefined()
  expect((await decode(request.source_image).metadata()).width).toBe(256)
  expect(errors).toEqual([])
})

test('interrogating an upload shows its caption', async ({ page }) => {
  const errors = trackPageErrors(page)
  const horde = await mockBackend(page)
  await page.goto('/artbot/interrogate')
  await page.waitForLoadState('networkidle')

  await upload(page)

  await expect(page.getByText(CAPTION).first()).toBeVisible({ timeout: 20000 })
  expect(horde.interrogations[0].forms).toEqual([{ name: 'caption' }])
  expect(horde.interrogations[0].source_image).toBeTruthy()
  await expectNoCrash(page)
  expect(errors).toEqual([])
})

test.describe('actions on a saved image', () => {
  const reuseSettings = async (
    page: Page,
    maskData: unknown,
    sourceMask = '',
    denoisingStrength = savedImage.denoising_strength
  ) => {
    await seedSavedImage(page, {
      ...savedImage,
      source_image: savedImage.base64String,
      source_mask: sourceMask,
      denoising_strength: denoisingStrength,
      maskData
    })
    await copyGallerySettings(page)
  }

  const copyGallerySettings = async (page: Page) => {
    await page
      .locator('.szh-menu-button')
      .filter({ has: page.locator('.tabler-icon-copy') })
      .click()
    await page
      .getByRole('menuitem', { name: 'Use all settings from this image' })
      .click()
    await page.waitForURL(/\/create\?edit=true/)
  }

  for (const action of ['Clear mask', 'Remove inpainting']) {
    test(`${action} keeps a reused mask cleared after reload`, async ({
      page
    }) => {
      const horde = await mockBackend(page)
      const layer = JSON.stringify({
        background: 'black',
        objects: [
          {
            type: 'Rect',
            left: 0,
            top: 0,
            width: 64,
            height: 128,
            fill: 'white'
          }
        ]
      })
      await reuseSettings(page, layer)
      await expect
        .poll(async () => (await savedInput(page))?.source_mask)
        .toBeTruthy()

      const showMask = async () => {
        await page.getByText('Inpainting', { exact: true }).last().click()
        const canvas = page.locator('#canvas_mask')
        await expect(canvas).toBeVisible()
        await expect
          .poll(() =>
            canvas.evaluate(
              (node: HTMLCanvasElement) =>
                node.getContext('2d')!.getImageData(30, 64, 1, 1).data[0]
            )
          )
          .toBeGreaterThan(240)
      }

      if (action === 'Clear mask') {
        await showMask()
        await page
          .locator('#canvas-wrapper')
          .locator('..')
          .locator('.tabler-icon-settings')
          .click()
        await page.getByText(action, { exact: true }).click()
        await page
          .getByRole('dialog')
          .getByRole('button', { name: 'Delete', exact: true })
          .click()
      } else {
        await page.getByRole('button', { name: action, exact: true }).click()
      }

      await expect
        .poll(async () => (await savedInput(page))?.source_mask)
        .toBe('')
      await page.reload()
      await page.getByTitle('Create new image').first().click()
      const request = await expectSubmission(horde)
      expect(request.source_processing).toBe('img2img')
      expect(request.source_mask).toBeUndefined()
      expect(request.source_image).toBe(savedImage.base64String)

      await page.goto(`/artbot/image/${savedImage.jobId}`)
      await page.getByAltText(savedImage.prompt).first().waitFor()
      await copyGallerySettings(page)
      await showMask()
    })
  }

  for (const mode of ['img2img', 'inpainting'] as const) {
    test(`restores zero denoise at the minimum and submits it for ${mode}`, async ({
      page
    }) => {
      const horde = await mockBackend(page)
      const raster = mode === 'inpainting' ? savedImage.base64String : ''
      await reuseSettings(
        page,
        null,
        raster,
        mode === 'inpainting' ? '0.00' : 0
      )
      const field = page
        .getByRole('textbox', { name: 'Denoising strength' })
        .first()
      const slider = page
        .getByRole('slider', { name: 'Denoising strength' })
        .first()
      await expect(field).toHaveValue('0.01')
      await expect(slider).toHaveValue('0.01')
      await expect(slider).toHaveAttribute('min', '0.01')
      // A freshly typed zero and the minimum chosen with the stepper agree.
      await field.fill('0')
      await field.press('Tab')
      await expect(field).toHaveValue('0.01')
      await field.press('ArrowUp')
      await expect(field).toHaveValue('0.06')
      await field.press('ArrowDown')
      await expect(field).toHaveValue('0.01')
      await page.getByTitle('Create new image').first().click()
      const request = await expectSubmission(horde)
      expect(request.source_processing).toBe(mode)
      expect(request.params.denoising_strength).toBe(0.01)
    })
  }

  test('reused settings render the saved Fabric mask into the outgoing request', async ({
    page
  }) => {
    const horde = await mockBackend(page)
    await reuseSettings(
      page,
      JSON.stringify({
        background: 'black',
        objects: [
          {
            type: 'Rect',
            left: 0,
            top: 0,
            width: 64,
            height: 128,
            fill: 'white'
          }
        ]
      })
    )
    await page.getByTitle('Create new image').first().click()
    const request = await expectSubmission(horde)
    expect(request.source_image).toBe(savedImage.base64String)
    expect(request.source_processing).toBe('inpainting')
    const { data, info } = await decode(request.source_mask)
      .greyscale()
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect([info.width, info.height]).toEqual([128, 128])
    expect(data[64 * info.width + 32]).toBeGreaterThan(240)
    expect(data[64 * info.width + 96]).toBeLessThan(15)
  })

  test('reused settings without a mask submit a plain img2img request', async ({
    page
  }) => {
    const horde = await mockBackend(page)
    await reuseSettings(page, null)
    await page.getByTitle('Create new image').first().click()
    const request = await expectSubmission(horde)
    expect(request.source_image).toBe(savedImage.base64String)
    expect(request.source_processing).toBe('img2img')
    expect(request.source_mask).toBeUndefined()
  })

  for (const hasRaster of [false, true]) {
    test(`a corrupt editable mask needs explicit recovery (saved raster: ${hasRaster})`, async ({
      page
    }) => {
      const errors = trackPageErrors(page)
      const horde = await mockBackend(page)
      const raster = hasRaster
        ? (await createTestImage('webp', 128, 128)).toString('base64')
        : ''
      await reuseSettings(
        page,
        { objects: [{ type: 'UnknownMaskObject' }] },
        raster
      )
      await expect(
        page
          .getByRole('alert')
          .filter({ hasText: 'could not restore the editable inpainting mask' })
      ).toBeVisible()
      await page.keyboard.press('Control+Enter')
      await expect(page.getByTitle('Create new image')).toHaveCount(0)
      expect(horde.submissions).toHaveLength(0)
      await page
        .getByRole('button', {
          name: hasRaster
            ? 'Use saved mask image'
            : 'Use source image without a mask'
        })
        .click()
      await page.getByTitle('Create new image').first().click()
      const request = await expectSubmission(horde)
      expect(request.source_image).toBe(savedImage.base64String)
      expect(request.source_processing).toBe(
        hasRaster ? 'inpainting' : 'img2img'
      )
      expect(request.source_mask).toBe(hasRaster ? raster : undefined)
      expect(errors).toEqual([])
    })
  }

  test('reroll requests the same image again', async ({ page }) => {
    const horde = await mockBackend(page)
    await seedSavedImage(page)

    await page.locator('.tabler-icon-refresh').first().click()

    const request = await expectSubmission(horde)
    expect(request.prompt).toContain(savedImage.prompt)
    expect(request.models).toEqual(savedImage.models)
    await expect(
      page.getByText('Re-rolling and requesting new image').first()
    ).toBeVisible()
  })

  test('reroll works on an older image', async ({ page }) => {
    const horde = await mockBackend(page)
    const [olderImage] = library.legacy
    await seedSavedImage(page, olderImage)

    await page.locator('.tabler-icon-refresh').first().click()

    const request = await expectSubmission(horde)
    expect(request.models).toEqual([olderImage.model])
  })

  test('upscale requests the upscaler', async ({ page }) => {
    const horde = await mockBackend(page)
    await seedSavedImage(page)

    await chooseMenuItem(page, 'Upscale image')

    const request = await expectSubmission(horde)
    expect(request.params.post_processing).toContain('RealESRGAN_x4plus')
    expect(request.prompt).toContain(savedImage.prompt)
  })

  test('use for img2img carries the image into a new job', async ({ page }) => {
    const horde = await mockBackend(page)
    await seedSavedImage(page)

    await chooseMenuItem(page, 'Use for img2img')
    await expect(page).toHaveURL(/panel=img2img/)
    await page.getByTitle('Create new image').first().click()

    const request = await expectSubmission(horde)
    expect(request.source_processing).toBe('img2img')
    expect(request.source_image).toBe(savedImage.base64String)
  })

  test('interrogate sends the saved image', async ({ page }) => {
    const horde = await mockBackend(page)
    await seedSavedImage(page)

    await chooseMenuItem(page, 'Interrogate (img2text)')

    await expect(page).toHaveURL(/\/interrogate/)
    await expect(page.getByText(CAPTION).first()).toBeVisible({
      timeout: 20000
    })
    expect(horde.interrogations[0].source_image).toBe(savedImage.base64String)
  })
})
