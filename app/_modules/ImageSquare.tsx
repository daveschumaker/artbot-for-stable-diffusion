/* eslint-disable @next/next/no-img-element */
import { JobImageDetails } from '_types'
import { previewSource } from 'app/_utils/imageData'
import placeholderImage from '../../public/placeholder.gif'

interface ImageSquareProps {
  imageDetails: JobImageDetails
  size?: number
  id?: string
  imageType?: string
  loading?: 'eager' | 'lazy'
}

export default function ImageSquare({
  imageDetails,
  size = 180,
  id,
  loading,
  imageType
}: ImageSquareProps) {
  const preview = imageDetails.thumbnail || imageDetails.base64String

  return (
    <div
      className="overflow-hidden relative"
      style={{ width: `${size}px`, height: `${size}px`, position: 'relative' }}
    >
      <img
        id={id}
        loading={loading}
        src={preview ? previewSource(preview, imageType) : placeholderImage.src}
        alt={imageDetails?.prompt || ''}
        className="mx-auto rounded"
        style={{ objectFit: 'cover', width: `${size}px`, height: `${size}px` }}
      />
    </div>
  )
}
