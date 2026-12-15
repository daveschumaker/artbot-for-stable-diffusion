'use client'

import { type ReactElement, useSyncExternalStore } from 'react'

function subscribe(resize: () => void) {
  window.addEventListener('resize', resize)
  return () => window.removeEventListener('resize', resize)
}

function columnCount() {
  const width = window.innerWidth
  if (width > 1900) return 7
  if (width > 1700) return 6
  if (width > 1500) return 5
  if (width > 1200) return 4
  if (width > 1000) return 3
  return 2
}

export default function MasonryLayout({
  children,
  gap = 20
}: {
  children: ReactElement[]
  gap?: number
}) {
  // The client-mounted gallery can render immediately. Only crossing a
  // breakpoint should regroup tiles, not a change in browser chrome height.
  const columns = useSyncExternalStore(subscribe, columnCount, () => 0)
  if (!columns) return null

  const groups = Array.from({ length: columns }, (): ReactElement[] => [])
  children.forEach((child, i) => {
    groups[i % columns].push(
      <div style={{ marginBottom: gap }} key={child.key ?? i}>
        {child}
      </div>
    )
  })

  return (
    <div style={{ display: 'flex' }}>
      {groups.map((group, i) => (
        <div
          style={{ marginLeft: i > 0 ? gap : 0, flex: 1 }}
          key={i}
          className="is_col"
        >
          {group}
        </div>
      ))}
    </div>
  )
}
