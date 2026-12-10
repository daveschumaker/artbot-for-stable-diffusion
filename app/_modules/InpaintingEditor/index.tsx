import React, { useEffect, useState } from 'react'
import { useInput } from '../InputProvider/context'
import InpaintingCanvas from 'app/_data-models/InpaintingCanvas'
import ToolBar from './Toolbar'
import styles from './inpaintingEditor.module.css'
import { getMaxValidCanvasWidth } from 'app/_utils/fabricUtils'
import { showErrorToast } from 'app/_utils/notificationUtils'

function InpaintingEditor() {
  const { input, setInput } = useInput()
  // Painting updates the form's mask. Import its saved pixels once when the editor opens.
  const [initial] = useState(() => ({
    image: input.source_image,
    mask: input.source_mask
  }))
  const [canvas, setCanvas] = useState<InpaintingCanvas | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const editor = new InpaintingCanvas({ setInput, signal })
    async function open() {
      await editor.importImage(initial.image)
      if (signal.aborted) return
      if (initial.mask) await editor.importMask(initial.mask)
      if (signal.aborted) return
      editor.enableDrawing()
      setCanvas(editor)
    }

    open().catch(() => {
      if (!signal.aborted)
        showErrorToast({
          message: 'ArtBot could not open the inpainting image or mask.'
        })
    })
    return () => controller.abort()
  }, [initial, setInput])

  const maxCanvasWidth = getMaxValidCanvasWidth()

  return (
    <div>
      <ToolBar canvas={canvas} />
      <div
        className="w-full"
        id="canvas-wrapper"
        style={{
          margin: '0 auto',
          maxWidth: `${maxCanvasWidth}px`
        }}
      >
        <div className="relative">
          <canvas id="canvas_v2" className={styles.canvas} />
          <canvas
            id="canvas_mask"
            className={styles.canvas}
            style={{ position: 'absolute', top: 0, left: 0 }}
          />
        </div>
      </div>
    </div>
  )
}

export default React.memo(InpaintingEditor)
