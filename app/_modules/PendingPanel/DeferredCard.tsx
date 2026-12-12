import { useEffect, useState } from 'react'
import { loadDoneCard } from 'app/_controllers/pendingJobsCache'

// Virtuoso mounts only the visible rows. Give the row height until its
// card arrives so the list can measure its viewport and keep scrolling.
export default function DeferredCard({ id }: { id: number }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (failed) return
    let active = true
    loadDoneCard(id).catch(() => {
      if (active) setFailed(true)
    })
    return () => {
      active = false
    }
  }, [id, failed])
  return (
    <div aria-busy={!failed} style={{ minHeight: 156 }}>
      {failed && (
        <button type="button" onClick={() => setFailed(false)}>
          Retry loading image
        </button>
      )}
    </div>
  )
}
