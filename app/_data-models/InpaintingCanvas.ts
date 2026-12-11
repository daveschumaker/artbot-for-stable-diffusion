import { basePath } from 'BASE_PATH'
interface InpaintingCanvasOptions {
  signal: AbortSignal
  setInput: (data: Partial<DefaultPromptInput>) => void
}

interface Point {
  x: number
  y: number
}

import { SourceProcessing } from '_types/horde'
import DefaultPromptInput from './DefaultPromptInput'
import { inferMimeTypeFromBase64 } from 'app/_utils/imageUtils'
import { storeCanvas } from 'app/_store/canvasStore'

export const clearedInpaintingMask = {
  maskData: null,
  source_mask: '',
  source_processing: SourceProcessing.Img2Img
} satisfies Partial<DefaultPromptInput>

type Edge = 'top' | 'bottom' | 'left' | 'right'
const maskOverlap = 4

interface MaskSnapshot {
  png: string
  origin: Point
}

class InpaintingCanvas {
  private readonly signal: AbortSignal
  setInput: (data: Partial<DefaultPromptInput>) => void
  private undoStack: MaskSnapshot[] = []
  private redoStack: MaskSnapshot[] = []
  private historyVersion = 0
  private origin: Point = { x: 0, y: 0 }

  private brushSize: number = 20
  private imageCanvas: HTMLCanvasElement
  private imageCtx: CanvasRenderingContext2D

  private maskCanvas: HTMLCanvasElement
  private maskCtx: CanvasRenderingContext2D
  private isEraseMode: boolean = false

  private sourceWidth: number
  private sourceHeight: number

  constructor(options: InpaintingCanvasOptions) {
    this.signal = options.signal
    // Create the image and mask canvases
    this.imageCanvas = document.getElementById('canvas_v2') as HTMLCanvasElement
    if (!this.imageCanvas) {
      throw new Error("Could not find canvas element with ID 'canvas'.")
    }
    this.imageCtx = this.imageCanvas.getContext('2d')!

    this.maskCanvas = document.getElementById(
      'canvas_mask'
    ) as HTMLCanvasElement
    this.maskCtx = this.maskCanvas.getContext('2d')!
    this.maskCtx.strokeStyle = 'rgba(255, 255, 255, 0)'

    // this.maskCanvas.style.zIndex = '100'
    this.maskCanvas.style.cursor = 'crosshair'

    this.sourceWidth = 0
    this.sourceHeight = 0

    this.imageCanvas.parentElement?.appendChild(this.maskCanvas)

    this.maskCanvas.style.position = 'absolute'
    this.maskCanvas.style.top = '0'
    this.maskCanvas.style.left = '0'
    this.maskCanvas.style.opacity = '0.7'

    this.setInput = options.setInput
  }

  private captureCanvasState(): MaskSnapshot {
    return {
      png: this.maskCanvas.toDataURL(),
      origin: this.origin
    }
  }

  static outputMask(base64: string): Promise<string> {
    let fullDataString = base64

    if (fullDataString.indexOf('data:') === -1) {
      fullDataString = `data:${inferMimeTypeFromBase64(
        base64
      )};base64,${base64}`
    }

    return new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => {
        // Create a canvas and draw the image onto it
        const canvas = document.createElement('canvas')
        canvas.width = img.width
        canvas.height = img.height
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject('Failed to get 2d context')
          return
        }
        ctx.drawImage(img, 0, 0)

        // Get the image data
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height)

        // Iterate over the image data
        for (let i = 0; i < imageData.data.length; i += 4) {
          const alpha = imageData.data[i + 3]
          if (alpha === 0) {
            // Transparent pixel
            imageData.data[i] = 0 // R
            imageData.data[i + 1] = 0 // G
            imageData.data[i + 2] = 0 // B
          } else {
            // Non-transparent pixel
            imageData.data[i] = 255 // R
            imageData.data[i + 1] = 255 // G
            imageData.data[i + 2] = 255 // B
          }
          imageData.data[i + 3] = 255 // Set alpha to fully opaque
        }

        // Put the modified image data back onto the canvas
        ctx.putImageData(imageData, 0, 0)

        // Convert the canvas back to a base64 string
        const modifiedBase64 = canvas.toDataURL()
        const [, base64str] = modifiedBase64.split(',')
        resolve(base64str)
      }

      img.onerror = () => {
        reject('Failed to load image')
      }

      img.src = fullDataString
    })
  }

  clearMaskCanvas = (): void => {
    this.maskCtx.clearRect(0, 0, this.maskCanvas.width, this.maskCanvas.height)
    this.undoStack = []
    this.redoStack = []
    this.historyVersion++
    storeCanvas('maskLayer', null)
    this.setInput(clearedInpaintingMask)
  }

  download = (base64Data: string, fileName = 'test') => {
    const ext = '.png'
    const linkSource = `${base64Data}`
    const downloadLink = document.createElement('a')
    downloadLink.setAttribute('id', 'temp-download-link')
    downloadLink.href = linkSource
    downloadLink.download = fileName.substring(0, 255) + ext // Only get first 255 characters so we don't break the max file name limit
    downloadLink.click()
    downloadLink.remove()
  }

  enableDrawing(): void {
    const canvas = this.maskCanvas
    let pointerId: number | null = null
    let lastPoint: Point
    let painted = false

    const position = (event: PointerEvent): Point => {
      const rect = canvas.getBoundingClientRect()
      return {
        x: ((event.clientX - rect.left) * canvas.width) / rect.width,
        y: ((event.clientY - rect.top) * canvas.height) / rect.height
      }
    }

    const options = { signal: this.signal }
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        if (pointerId !== null || !event.isPrimary || event.button !== 0) return
        canvas.setPointerCapture(event.pointerId)
        pointerId = event.pointerId
        lastPoint = position(event)
        painted = false
      },
      options
    )

    canvas.addEventListener(
      'pointermove',
      (event) => {
        if (event.pointerId !== pointerId) return
        const point = position(event)
        if (lastPoint.x === point.x && lastPoint.y === point.y) return
        if (!painted) this.undoStack.push(this.captureCanvasState())

        const ctx = this.maskCtx
        ctx.globalCompositeOperation = this.isEraseMode
          ? 'destination-out'
          : 'source-over'
        ctx.strokeStyle = 'white'
        ctx.lineWidth = this.brushSize
        ctx.lineCap = 'round'
        ctx.beginPath()
        ctx.moveTo(lastPoint.x, lastPoint.y)
        ctx.lineTo(point.x, point.y)
        ctx.stroke()
        lastPoint = point
        painted = true
      },
      options
    )

    const finish = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return
      pointerId = null
      if (!painted) return
      this.redoStack = []
      this.setInput({
        source_mask: this.exportMaskToBase64(),
        source_processing: SourceProcessing.InPainting
      })
    }
    canvas.addEventListener('pointerup', finish, options)
    canvas.addEventListener('pointercancel', finish, options)
    canvas.addEventListener('lostpointercapture', finish, options)
  }

  private expandLayer(
    ctx: CanvasRenderingContext2D,
    direction: Edge,
    pixels: number,
    fillColor: string,
    overlap = 0
  ) {
    const canvas = ctx.canvas
    const previous = document.createElement('canvas')
    previous.width = canvas.width
    previous.height = canvas.height
    previous.getContext('2d')!.drawImage(canvas, 0, 0)

    if (direction === 'left' || direction === 'right') canvas.width += pixels
    else canvas.height += pixels
    ctx.drawImage(
      previous,
      direction === 'left' ? pixels : 0,
      direction === 'top' ? pixels : 0
    )
    this.fillCanvas({
      ctx,
      direction,
      expandedCanvas: canvas,
      fillColor,
      pixels,
      overlap
    })
  }

  expandCanvas(direction: Edge, pixels: number): void {
    this.expandLayer(
      this.imageCtx,
      direction,
      pixels,
      this.getAverageColor(this.imageCanvas)
    )
    this.expandLayer(this.maskCtx, direction, pixels, 'white', maskOverlap)
    this.origin = {
      x: this.origin.x + (direction === 'left' ? pixels : 0),
      y: this.origin.y + (direction === 'top' ? pixels : 0)
    }

    // Expansion publishes this raster as the new source, even when the editor
    // originally downscaled a large upload. Later masks must match that source.
    this.sourceWidth = this.imageCanvas.width
    this.sourceHeight = this.imageCanvas.height

    this.setInput({
      source_image: this.exportImageCanvasToBase64(),
      source_mask: this.exportMaskCanvasToBase64(),
      source_processing: SourceProcessing.InPainting
    })
  }

  exportImageCanvasToBase64(): string {
    // Directly get the base64 representation of the imageCanvas content.
    const base64String = this.imageCanvas.toDataURL('image/png') // assuming you want a PNG format

    // Optional: Strip out the MIME type prefix (if you don't want it included)
    const base64Data = base64String.split(',')[1]

    return base64Data
  }

  exportMaskCanvasToBase64(): string {
    // Directly get the base64 representation of the imageCanvas content.
    const base64String = this.maskCanvas.toDataURL('image/png') // assuming you want a PNG format

    // Optional: Strip out the MIME type prefix (if you don't want it included)
    const base64Data = base64String.split(',')[1]

    return base64Data
  }

  // Export the mask as a base64 string
  exportMaskForHorde(): string {
    const exportCanvas = document.createElement('canvas')
    const exportCtx = exportCanvas.getContext('2d')!

    const width = this.maskCanvas.width
    const height = this.maskCanvas.height

    const intermediateCanvas = document.createElement('canvas')
    const intermediateCtx = intermediateCanvas.getContext('2d')!
    intermediateCanvas.width = width
    intermediateCanvas.height = height

    intermediateCtx.drawImage(this.maskCanvas, 0, 0)

    // Make sure intermediate canvas has strictly black or white pixels.
    const interImgData = intermediateCtx.getImageData(
      0,
      0,
      intermediateCanvas.width,
      intermediateCanvas.height
    )
    for (let i = 0; i < interImgData.data.length; i += 4) {
      const alpha = interImgData.data[i + 3]
      if (alpha > 0) {
        interImgData.data[i] = 255 // R
        interImgData.data[i + 1] = 255 // G
        interImgData.data[i + 2] = 255 // B
      } else {
        interImgData.data[i] = 0 // R
        interImgData.data[i + 1] = 0 // G
        interImgData.data[i + 2] = 0 // B
      }
      interImgData.data[i + 3] = 255 // A (set alpha to fully opaque)
    }
    intermediateCtx.putImageData(interImgData, 0, 0)

    // Now, we can draw the intermediate canvas to the export canvas.
    exportCanvas.width = width
    exportCanvas.height = height
    exportCtx.imageSmoothingEnabled = false
    exportCtx.drawImage(intermediateCanvas, 0, 0, width, height)

    return exportCanvas.toDataURL()
  }

  exportMaskToBase64(): string {
    // Match the currently saved source, which can be larger than the editing canvas.
    const tempCanvas = document.createElement('canvas')
    tempCanvas.width = this.sourceWidth
    tempCanvas.height = this.sourceHeight

    const ctx = tempCanvas.getContext('2d')
    if (!ctx) throw new Error('Failed to get 2d context')

    ctx.drawImage(this.maskCanvas, 0, 0, this.sourceWidth, this.sourceHeight)

    // Convert the temporary canvas to base64
    // Use png as webp transparency support can vary with browsers
    const fullBase64 = tempCanvas.toDataURL('image/png')
    const [, imgBase64String] = fullBase64.split(';base64,')
    return imgBase64String
  }

  fillCanvas({
    ctx,
    direction,
    expandedCanvas,
    fillColor,
    overlap = 0,
    pixels
  }: {
    ctx: CanvasRenderingContext2D
    direction: string
    expandedCanvas: HTMLCanvasElement
    fillColor: string
    overlap?: number
    pixels: number
  }) {
    ctx.fillStyle = fillColor

    switch (direction) {
      case 'top':
        ctx.fillRect(0, 0, expandedCanvas.width, pixels + overlap)
        break
      case 'bottom':
        ctx.fillRect(
          0,
          expandedCanvas.height - pixels - overlap,
          expandedCanvas.width,
          pixels + overlap
        )
        break
      case 'left':
        ctx.fillRect(0, 0, pixels + overlap, expandedCanvas.height)
        break
      case 'right':
        ctx.fillRect(
          expandedCanvas.width - pixels - overlap,
          0,
          pixels + overlap,
          expandedCanvas.height
        )
        break
    }
  }

  getAverageColor(canvas: HTMLCanvasElement): string {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Failed to get 2d context')

    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let red = 0,
      green = 0,
      blue = 0
    // alpha = 0

    for (let i = 0; i < imageData.length; i += 4) {
      red += imageData[i]
      green += imageData[i + 1]
      blue += imageData[i + 2]
      // alpha += imageData[i + 3]
    }

    const pixelCount = canvas.width * canvas.height
    const colors = [red / pixelCount, green / pixelCount, blue / pixelCount]
    return `rgb(${colors[0]},${colors[1]},${colors[2]})`
  }

  async importImage(source: string) {
    const image = new Image()
    image.src = `data:${inferMimeTypeFromBase64(source)};base64,${source}`
    await image.decode()
    if (this.signal.aborted) return

    this.sourceWidth = image.width
    this.sourceHeight = image.height
    const width = Math.min(image.width, 3072)
    const height = width * (image.height / image.width)
    this.imageCanvas.width = this.maskCanvas.width = width
    this.imageCanvas.height = this.maskCanvas.height = height
    this.imageCtx.drawImage(image, 0, 0, width, height)
  }

  async importMask(source: string) {
    const image = new Image()
    image.src = `data:${inferMimeTypeFromBase64(source)};base64,${source}`
    await image.decode()
    if (this.signal.aborted) return

    this.maskCtx.drawImage(
      image,
      0,
      0,
      this.maskCanvas.width,
      this.maskCanvas.height
    )
    this.setInput({ source_processing: SourceProcessing.InPainting })
  }

  setBrushSize(size: number): void {
    if (size < 2) size = 2
    if (size > 300) size = 300

    this.brushSize = size
  }

  setCheckerboardBackground(): Promise<void> {
    return new Promise((resolve) => {
      const bgImgSrc = `${basePath}/checkerboard.png`
      const bgImg = new Image()
      bgImg.onload = () => {
        const pattern = this.imageCtx.createPattern(bgImg, 'repeat')
        if (pattern) {
          this.imageCtx.fillStyle = pattern
          this.imageCtx.fillRect(
            0,
            0,
            this.imageCanvas.width,
            this.imageCanvas.height
          )
        }
        resolve() // Resolve the promise once the background is set
      }
      bgImg.src = bgImgSrc
    })
  }

  redo = (): void => {
    if (this.redoStack.length === 0) return // Nothing to redo

    const nextState = this.redoStack.pop()
    this.undoStack.push(this.captureCanvasState()) // Save current state before redoing

    this.restoreHistory(nextState!)
  }

  saveToDisk = async () => {
    try {
      // const mask = await InpaintingCanvas.outputMask(
      //   this.maskCanvas.toDataURL()
      // )

      // this.download(mask, '_mask')
      this.download(this.imageCanvas.toDataURL(), 'inpainting_img')
      this.download(this.maskCanvas.toDataURL(), 'inpainting_mask')
    } catch (err) {
      console.log(`Error downloading image and mask:`, err)
    }
  }

  toggleErase(bool?: boolean): void {
    if (bool === true || bool === false) {
      this.isEraseMode = bool
    } else {
      this.isEraseMode = !this.isEraseMode
    }
  }

  undo = (): void => {
    if (this.undoStack.length === 0) return // Nothing to undo

    const lastState = this.undoStack.pop()
    this.redoStack.push(this.captureCanvasState()) // Save current state before undoing

    this.restoreHistory(lastState!)
  }

  private restoreHistory(state: MaskSnapshot) {
    const version = this.historyVersion
    const img = new Image()
    img.onload = () => {
      if (this.signal.aborted || version !== this.historyVersion) return
      this.maskCtx.globalCompositeOperation = 'source-over'
      this.maskCtx.clearRect(
        0,
        0,
        this.maskCanvas.width,
        this.maskCanvas.height
      )
      // A snapshot made before expansion belongs at the shifted image origin.
      const left = this.origin.x - state.origin.x
      const top = this.origin.y - state.origin.y
      this.maskCtx.drawImage(img, left, top)
      const fillNewEdge = (direction: Edge, pixels: number) => {
        if (pixels > 0)
          this.fillCanvas({
            ctx: this.maskCtx,
            direction,
            expandedCanvas: this.maskCanvas,
            fillColor: 'white',
            pixels,
            overlap: maskOverlap
          })
      }
      fillNewEdge('left', left)
      fillNewEdge('top', top)
      fillNewEdge('right', this.maskCanvas.width - left - img.width)
      fillNewEdge('bottom', this.maskCanvas.height - top - img.height)
      this.setInput({ source_mask: this.exportMaskToBase64() })
    }
    img.src = state.png
  }
}

export default InpaintingCanvas
