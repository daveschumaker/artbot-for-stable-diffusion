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
import dynamic from 'next/dynamic'
import { useLibraryReady } from './LibraryRecovery'

const GlobalDataSync = dynamic(() => import('app/_modules/GlobalDataSync'), {
  loading: () => null
})
const DraftRestored = createContext<() => void>(() => {})

export const useDraftRestored = () => useContext(DraftRestored)

// Only a cold Create visit has a draft competing with initial catalog and
// account queries. Never pause queue processing or restart services on navigation.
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
      {children}
      {libraryReady && (started || pathname !== '/create') && (
        <GlobalDataSync />
      )}
    </DraftRestored.Provider>
  )
}
