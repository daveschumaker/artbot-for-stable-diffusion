import { useEffect, useState } from 'react'
import { parentPreview } from 'app/_utils/db'
import { IconPhotoUp } from '@tabler/icons-react'
import ImageSquare from 'app/_modules/ImageSquare'

export default function ParentImage({
  imageId,
  parentJobId
}: {
  imageId?: number
  parentJobId: string
}) {
  const [parentImage, setParentImage] = useState('')

  useEffect(() => {
    let active = true
    setParentImage('')
    if (!parentJobId) return
    parentPreview(parentJobId, imageId).then((parent) => {
      if (active && parent) setParentImage(parent.preview)
    })
    return () => {
      active = false
    }
  }, [imageId, parentJobId])

  if (!parentImage) {
    return null
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="text-sm font-bold flex flex-row gap-2 items-center mb-[4px]">
        <IconPhotoUp />
        Parent image
      </div>
      <div>
        <ImageSquare imageDetails={{ base64String: parentImage }} size={140} />
      </div>
    </div>
  )
}
