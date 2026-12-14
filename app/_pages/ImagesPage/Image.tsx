/* eslint-disable @next/next/no-img-element */
import React from 'react'
import placeholderImage from '../../../public/placeholder.gif'
import { previewSource } from 'app/_utils/imageData'
import ImageSquare from 'app/_modules/ImageSquare'

// Only preview fields cross this memo boundary. IndexedDB can return a new
// object for the same image after a filter, selection or favorite change.
function Image({
  alt,
  id,
  preview,
  width,
  height,
  loading,
  grid
}: {
  alt: string
  id: string
  preview: string
  width?: number
  height?: number
  loading: 'eager' | 'lazy'
  grid: boolean
}) {
  if (grid) {
    return (
      <ImageSquare
        id={id}
        imageDetails={{ base64String: preview, prompt: alt }}
        loading={loading}
      />
    )
  }

  return (
    <img
      alt={alt}
      loading={loading}
      src={preview ? previewSource(preview) : placeholderImage.src}
      id={id}
      height={height}
      width={width}
      style={{
        borderRadius: '4px',
        display: 'block',
        maxWidth: '300px',
        width: '100%'
      }}
    />
  )
}

export default React.memo(Image)
