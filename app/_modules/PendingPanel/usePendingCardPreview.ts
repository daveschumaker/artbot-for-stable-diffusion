import { useEffect, useState } from 'react'
import { getImageDetails } from 'app/_utils/db'

// A thumbnail can be absent when the browser could not resize a saved image.
export function usePendingCardPreview(card: {
  jobId: string
  thumbnail?: string
  base64String?: string
  hordeRequestId?: string
}) {
  const preview = card.thumbnail || card.base64String
  const [fallback, setFallback] = useState<{ id: string; image: string }>()
  const { jobId, hordeRequestId } = card
  useEffect(() => {
    if (preview || !hordeRequestId) return
    let active = true
    getImageDetails(jobId)
      .then((row) => {
        if (active && row?.base64String)
          setFallback({ id: jobId, image: row.base64String })
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [jobId, hordeRequestId, preview])
  return preview || (fallback?.id === jobId ? fallback.image : undefined)
}
