'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ComponentProps, useState } from 'react'

// Keep the return path to Create warm. Other persistent links wait for
// pointer, keyboard or touch intent instead of preloading every route.
export default function NavigationLink({
  href,
  children,
  className,
  onClick
}: Pick<
  ComponentProps<typeof Link>,
  'href' | 'children' | 'className' | 'onClick'
>) {
  const pathname = usePathname()
  const [warm, setWarm] = useState(false)
  const returnToCreate = href === '/create' && pathname !== '/create'
  const prepare = () => setWarm(true)
  return (
    <Link
      href={href}
      className={className}
      onClick={onClick}
      prefetch={returnToCreate || warm ? null : false}
      onPointerEnter={prepare}
      onFocus={prepare}
      onTouchStart={prepare}
    >
      {children}
    </Link>
  )
}
