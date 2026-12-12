'use client'

import Link from 'next/link'
import { ComponentProps, useState } from 'react'

// Persistent navigation is visible on every route. Warm only destinations
// the user points at, focuses with the keyboard or touches.
export default function NavigationLink({
  href,
  children,
  className,
  onClick
}: Pick<
  ComponentProps<typeof Link>,
  'href' | 'children' | 'className' | 'onClick'
>) {
  const [warm, setWarm] = useState(false)
  const prepare = () => setWarm(true)
  return (
    <Link
      href={href}
      className={className}
      onClick={onClick}
      prefetch={warm ? null : false}
      onPointerEnter={prepare}
      onFocus={prepare}
      onTouchStart={prepare}
    >
      {children}
    </Link>
  )
}
