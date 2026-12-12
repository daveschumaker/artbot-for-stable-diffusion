'use client'

import { ReactNode } from 'react'
import { useSelectedLayoutSegments } from 'next/navigation'
import { useLibraryReady } from 'app/_providers/LibraryRecovery'
import PageTitle from 'app/_components/PageTitle'

// Default to waiting for recovery. These routes either have no local data or
// gate their own library-dependent controls inside the page.
const publicRoutes = new Set([
  'create',
  'settings',
  'about',
  'changelog',
  'contact',
  'contributors',
  'faq',
  'privacy'
])

export default function LibraryRoute({ children }: { children: ReactNode }) {
  const [segment, child] = useSelectedLayoutSegments() ?? []
  const ready = useLibraryReady()
  if (ready || (segment && publicRoutes.has(segment))) return children
  if (segment === 'info' && !child) return children
  if (segment === 'images') return <PageTitle>Your images</PageTitle>
  if (segment === 'pending') return <PageTitle>Image queue</PageTitle>
  return null
}
