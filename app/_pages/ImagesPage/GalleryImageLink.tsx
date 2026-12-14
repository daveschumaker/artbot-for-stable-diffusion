import Link from 'next/link'
import type { MouseEventHandler, ReactNode } from 'react'

interface Props {
  children: ReactNode
  href: string
  selecting: boolean
  onClick: MouseEventHandler<HTMLElement>
  tabIndex?: number
}

export default function GalleryImageLink({
  children,
  href,
  selecting,
  ...props
}: Props) {
  if (selecting) {
    return (
      <div className="relative cursor-pointer" {...props}>
        {children}
      </div>
    )
  }
  return (
    <Link href={href} prefetch={false} {...props}>
      {children}
    </Link>
  )
}
