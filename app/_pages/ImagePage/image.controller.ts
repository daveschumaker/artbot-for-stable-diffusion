import { fetchRelatedImages } from 'app/_utils/db'
import type CreateImageRequest from 'app/_data-models/CreateImageRequest'

export async function getRelatedImages(parentJobId: string) {
  if (!parentJobId) return []
  const images: CreateImageRequest[] = await fetchRelatedImages(
    parentJobId,
    100
  )
  return images.sort((a, b) => Number(b.id) - Number(a.id))
}
