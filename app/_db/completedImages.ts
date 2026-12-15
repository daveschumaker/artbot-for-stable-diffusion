import Dexie from 'dexie'
import { JobStatus } from '_types'
import { db } from './dexie'
import { galleryPreviews } from './galleryIndex'
import { thumbnailState } from './galleryThumbnails'

// Pending displays a thumbnail. Opening or copying the card reads the
// original image and its generation settings from the gallery by jobId.
export function completedCard(saved: Record<string, any>) {
  return {
    jobId: saved.jobId,
    hordeRequestId: saved.hordeRequestId ?? saved.jobId,
    parentJobId: saved.parentJobId,
    thumbnail: saved.thumbnail,
    timestamp: saved.timestamp,
    prompt: saved.prompt,
    models: saved.models,
    steps: saved.steps,
    sampler: saved.sampler,
    width: saved.width,
    height: saved.height,
    favorited: saved.favorited,
    upscaled: saved.upscaled,
    shareImagesExternally: saved.shareImagesExternally,
    userRating: saved.userRating,
    jobStatus: JobStatus.Done
  }
}

// Only a committed generation can seed the gallery. Keep rollback and failed
// batch-card writes from exposing an image that was never saved.
export async function putCompletedImage(image: Record<string, any>) {
  const library = db
  const id = await library.completed.put(image)
  if (!image.thumbnail || !image.jobId) return
  const state = thumbnailState(library, true)
  // A nested Dexie transaction can complete while its parent can still
  // roll back and make this auto-incremented ID available for reuse.
  let transaction = Dexie.currentTransaction
  while (transaction?.parent) transaction = transaction.parent
  transaction?.on('complete', () => {
    if (db === library && library.isOpen()) {
      const previews = galleryPreviews()
      const tile = previews.remember(
        { ...image, id, jobId: image.jobId },
        previews.revision,
        state
      )
      previews.persist(library, [tile])
    }
  })
}

export const _getImageDetails = async (jobId: string) => {
  return await db.completed.where('jobId').equals(jobId).first()
}

// The modal and its children often ask for the same image together. Share a
// read for one second, scoped to the selected database even across restores.
const imageReads = new WeakMap<
  typeof db,
  Map<string, ReturnType<typeof _getImageDetails>>
>()
function readImageDetails(jobId: string) {
  let reads = imageReads.get(db)
  if (!reads) {
    reads = new Map()
    imageReads.set(db, reads)
  }
  const cached = reads.get(jobId)
  if (cached) return cached

  const read = _getImageDetails(jobId)
  reads.set(jobId, read)
  const expire = () => {
    // An edit may already have invalidated this read and started another.
    if (reads.get(jobId) === read) reads.delete(jobId)
  }
  setTimeout(expire, 1000)
  read.catch(expire)
  return read
}

export const getImageDetails = Object.assign(readImageDetails, {
  delete: (jobId: string) => imageReads.get(db)?.delete(jobId)
})
