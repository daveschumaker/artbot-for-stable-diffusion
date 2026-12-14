/* eslint-disable @next/next/no-img-element */
import React, { CSSProperties } from 'react'

import placeholderImage from '../../../public/placeholder.gif'
import { previewSource } from 'app/_utils/imageData'

function Image({
  alt,
  id,
  imageJob,
  loading,
  style
}: {
  alt: string
  id?: string
  loading?: 'eager' | 'lazy'
  imageJob: {
    thumbnail?: string
    base64String: string
    height?: number
    width?: number
  }
  style?: CSSProperties
}) {
  const preview = imageJob.thumbnail || imageJob.base64String

  return (
    <img
      alt={alt}
      loading={loading}
      src={preview ? previewSource(preview) : placeholderImage.src}
      id={id}
      height={imageJob.height}
      width={imageJob.width}
      style={{ borderRadius: '4px', ...style }}
    />
  )
}

export default React.memo(Image)
