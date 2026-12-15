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
const ReleaseSync = createContext<() => void>(() => {})

export function useStartupReady(ready: boolean) {
  const release = useContext(ReleaseSync)
  useEffect(() => {
    if (ready) release()
  }, [ready, release])
}

// Give the first draft or gallery page priority over catalog and account
// queries. Queue processing stays independent, and navigation never stops sync.
export default function StartupSync({ children }: { children: ReactNode }) {
  const libraryReady = useLibraryReady()
  const pathname = usePathname()
  const defer = pathname === '/create' || pathname === '/images'
  const [started, setStarted] = useState(false)
  const release = useCallback(() => setStarted(true), [])
  useEffect(() => {
    if (!libraryReady || started) return
    if (!defer) {
      release()
      return
    }
    // A stalled decoder or database must not starve other consumers.
    const timer = setTimeout(release, 1500)
    return () => clearTimeout(timer)
  }, [libraryReady, defer, started, release])

  return (
    <ReleaseSync.Provider value={release}>
      {children}
      {libraryReady && (started || !defer) && <GlobalDataSync />}
    </ReleaseSync.Provider>
  )
}
