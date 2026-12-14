import { basePath } from 'BASE_PATH'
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
  // A normal click opens the viewer. Keep a native link for new tabs and
  // copying URLs without subscribing every tile to router updates.
  return (
    <a href={basePath + href} {...props}>
      {children}
    </a>
  )
}
