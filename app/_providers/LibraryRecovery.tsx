'use client'
import { ReactNode, useEffect, useState, useSyncExternalStore } from 'react'
import { browserStorage, SELECTION_KEY } from 'app/_backup/platform'

type Startup = 'ready' | 'recovering' | 'failed'

function checkJournal(): Startup {
  try {
    return browserStorage()?.getItem(`${SELECTION_KEY}:transition`)
      ? 'recovering'
      : 'ready'
  } catch {
    return 'failed'
  }
}

// The server can render navigation, but only the browser can safely mount
// the library. Later transitions are handled by BackupActivityGuard.
const subscribe = () => () => {}

export default function LibraryRecovery({ children }: { children: ReactNode }) {
  const [startup, setStartup] = useState(checkJournal)
  const status = useSyncExternalStore(
    subscribe,
    () => startup,
    () => null
  )

  useEffect(() => {
    if (status !== 'recovering') return
    let stopped = false
    import('app/_backup')
      .then(({ appBackup }) => appBackup().recoverPreferences())
      .then(() => {
        if (!stopped) setStartup('ready')
      })
      .catch(() => {
        if (!stopped) setStartup('failed')
      })
    return () => {
      stopped = true
    }
  }, [status])

  if (status === null) return null
  if (status === 'ready') return children
  return (
    <div role="status" className="mt-[var(--headerNav-height)] p-6">
      {status === 'failed'
        ? 'ArtBot could not finish recovering your library preferences. Free device space and try again. Your image libraries have been retained.'
        : 'Recovering your library preferences…'}
      {status === 'failed' && (
        <button
          type="button"
          className="underline ml-3"
          onClick={() => window.location.reload()}
        >
          Try again
        </button>
      )}
    </div>
  )
}
