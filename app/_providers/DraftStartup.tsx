'use client'

import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState
} from 'react'
import { usePathname } from 'next/navigation'
import { useLibraryReady } from './LibraryRecovery'

const BackgroundReady = createContext(true)
const DraftRestored = createContext<() => void>(() => {})

export const useBackgroundReady = () => useContext(BackgroundReady)
export const useDraftRestored = () => useContext(DraftRestored)

// Only a cold Create visit has a draft competing with initial catalog and
// sidebar work. Never pause queue processing or restart services on navigation.
export default function DraftStartup({ children }: { children: ReactNode }) {
  const libraryReady = useLibraryReady()
  const pathname = usePathname()
  const [started, setStarted] = useState(false)
  const release = useCallback(() => setStarted(true), [])
  useEffect(() => {
    if (!libraryReady || started) return
    if (pathname !== '/create') {
      release()
      return
    }
    // A stalled mask decoder or failed route must not starve other consumers.
    const timer = setTimeout(release, 1500)
    return () => clearTimeout(timer)
  }, [libraryReady, pathname, started, release])

  return (
    <DraftRestored.Provider value={release}>
      <BackgroundReady.Provider
        value={libraryReady && (started || pathname !== '/create')}
      >
        {children}
      </BackgroundReady.Provider>
    </DraftRestored.Provider>
  )
}
