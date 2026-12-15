import type { ExportProgress } from 'dexie-export-import/dist/export'

import { db } from 'app/_db/dexie'
import { getImageDetails, putCompletedImage } from 'app/_db/completedImages'
import {
  setStorageQuotaLimit,
  setUnsupportedBrowser
} from 'app/_store/appStore'
import { filteredGalleryPage, galleryPreviews } from 'app/_db/galleryIndex'
import type CreateImageRequest from 'app/_data-models/CreateImageRequest'

export { _getImageDetails, getImageDetails } from 'app/_db/completedImages'
export { galleryPreviewPage as fetchGalleryPage } from 'app/_db/galleryIndex'

interface ThumbnailProgress {
  total: number
  current: number
  state?: string
}

// Compatibility entry points share the staged recovery engine with Settings.
export const dbImport = async (blob: Blob) => {
  const { appBackup } = await import('app/_backup')
  const report = await appBackup().restore([blob])
  db.close()
  return report
}

export const dbExport = async (
  onProgress?: (progress: ExportProgress) => void
) => {
  const { appBackup } = await import('app/_backup')
  return appBackup().exportCompatibility(onProgress)
}

export const addImageToDexie = async ({
  base64String,
  hordeImageId = '',
  jobId,
  type,
  force
}: {
  base64String: string
  hordeImageId: string
  jobId: string
  type?: string
  force?: boolean
}) => {
  if (force) {
    await db.images.put({
      jobId,
      base64String,
      hordeImageId,
      type,
      timestamp: Date.now()
    })
  } else {
    await db.images.add({
      jobId,
      base64String,
      hordeImageId,
      type,
      timestamp: Date.now()
    })
  }
}

export const deleteImageFromDexie = async (jobId: string) => {
  await db.images.where('jobId').equals(jobId).delete()
}

export const getJobImagesFromDexie = async (jobId: string) => {
  return await db.images.where('jobId').equals(jobId).toArray()
}

export const generateThumbnails = async (
  cb: (progress: ThumbnailProgress) => void = () => {},
  signal?: AbortSignal
) => {
  const [{ appBackup }, { rebuildThumbnails }] = await Promise.all([
    import('app/_backup'),
    import('app/_db/maintenance')
  ])
  return rebuildThumbnails(appBackup(), { onProgress: cb, signal })
}

export const setDefaultPrompt = async (prompt: string) => {
  const result = (await getDefaultPrompt()) || []
  const [defaultPrompt] = result

  if (!defaultPrompt || !defaultPrompt.timestamp) {
    await db.prompts.add({
      prompt,
      promptType: 'default',
      timestamp: Date.now()
    })
  } else if (defaultPrompt.id) {
    await db.prompts.update(defaultPrompt.id, {
      prompt,
      promptType: 'default',
      timestamp: Date.now()
    })
  }

  return defaultPrompt
}

export const getDefaultPrompt = async () => {
  try {
    return (
      (await db?.prompts
        ?.where({ promptType: 'default' })
        .limit(1)
        ?.toArray()) || []
    )
  } catch (err: any) {
    if (
      err.message.indexOf(
        'A mutation operation was attempted on a database that did not allow mutations'
      ) >= 0
    ) {
      setUnsupportedBrowser(true)
    }
    return []
  }
}

export const getPrompts = async (promptType: string, promptType2?: string) => {
  return (
    (await db?.prompts
      ?.orderBy('id')
      ?.filter(function (prompt: { promptType: string }) {
        if (promptType2 && prompt.promptType === promptType2) {
          return true
        }

        return prompt.promptType === promptType
      })
      ?.reverse()
      ?.toArray()) || []
  )
}

// Useful for fetching date user first used site.
export const fetchFirstCompletedJob = async () => {
  return await db?.completed?.orderBy('id')?.limit(1).first()
}

export const _allCompletedJobs = async () => {
  return await db?.completed?.orderBy('id')?.toArray()
}

export const bulkDeleteImages = async (images: Array<number | string>) => {
  return db.completed.bulkDelete(images)
}

export async function* selectedGalleryImages(ids: number[]) {
  const library = db
  for (const id of ids) {
    const image = await library.completed.get(id)
    if (!image) throw new Error('A selected image is no longer available.')
    yield image
  }
}

export const countCompletedJobs = async () => {
  return await db?.completed?.orderBy('timestamp').count()
}

export const countFilterCompleted = async ({
  filterType = 'favorited',
  model = ''
} = {}) => {
  const { totalImages } = await filteredGalleryPage({
    filterType,
    model,
    sort: 'old',
    offset: 0,
    limit: 0
  })
  return totalImages
}

export const filterCompletedByModel = (model: string) =>
  countFilterCompleted({ filterType: 'model', model })

export const filterCompletedJobs = async ({
  limit = 100,
  offset = 0,
  sort = 'new',
  filterType = 'favorited',
  model = ''
} = {}) => {
  const { images } = await filteredGalleryPage({
    filterType,
    model,
    sort,
    offset,
    limit
  })
  return images
}

export const fetchCompletedJobs = async ({
  limit = 100,
  offset = 0,
  sort = 'new'
} = {}) => {
  if (sort === 'old') {
    return await db?.completed
      ?.orderBy('timestamp')
      .offset(offset)
      .limit(limit)
      .toArray()
  } else {
    return await db?.completed
      ?.orderBy('timestamp')
      .reverse()
      .offset(offset)
      .limit(limit)
      .toArray()
  }
}

// Read only primary keys up front; hold one image record at a time while exporting.
export async function* iterateCompletedJobs({
  offset = 0,
  limit = 100,
  sort = 'new'
} = {}) {
  let collection = db.completed.orderBy('timestamp')
  if (sort !== 'old') collection = collection.reverse()
  const keys = await collection.offset(offset).limit(limit).primaryKeys()
  for (const key of keys) yield await db.completed.get(key)
}

export const fetchCompletedJobsById = async (ids: string[] = []) => {
  return await db?.completed
    .where('jobId')
    .anyOf([...ids])
    .toArray()
}

export const fetchRelatedImages = async (
  parentJobId: string,
  limit: number = 100,
  sort?: string
) => {
  if (!limit) {
    limit = Infinity
  }

  if (sort === 'normal') {
    return await db?.completed?.where({ parentJobId }).limit(limit).toArray()
  } else {
    return await db?.completed
      ?.where({ parentJobId })
      .limit(limit)
      .reverse()
      .toArray()
  }
}

export const getParentJobDetails = async (jobId: string) => {
  const results: CreateImageRequest[] =
    (await fetchRelatedImages(jobId, 1, 'normal')) || []
  const details: CreateImageRequest = results[0] || {}
  return details
}

export async function firstRelatedImageId(
  parentJobId: string
): Promise<number | undefined> {
  const [id] = await db.completed
    .where('parentJobId')
    .equals(parentJobId)
    .limit(1)
    .primaryKeys()
  return id
}

export async function parentPreview(parentJobId: string, currentId?: number) {
  const library = db
  const id = await firstRelatedImageId(parentJobId)
  if (id === undefined || id === currentId || library !== db) return
  const [parent] = await galleryPreviews().read(library, [id])
  return parent
}

export const updateCompletedJob = async (
  tableId: number,
  updatedObject: object
) => {
  await db.completed.update(tableId, updatedObject)
}

export const addCompletedJobToDexie = async (imageDetails = {}) => {
  try {
    await db.transaction('rw', db.completed, async () => {
      const jobId = (imageDetails as { jobId?: string }).jobId
      if (jobId && (await db.completed.where('jobId').equals(jobId).first())) {
        return
      }
      await putCompletedImage(Object.assign({}, imageDetails))
    })
  } catch (err: any) {
    console.log(`Uh oh! An error occurred!`)
    console.log(err.message)

    if (err.name === 'QuotaExceededError') {
      setStorageQuotaLimit(true)
    }
    throw err
  }
}

export const updateCompletedJobByJobId = async (
  jobId: string = '',
  updateFields: any
) => {
  if (!jobId) return

  await db.completed
    .where('jobId')
    .equals(jobId)
    .modify((job: any) => {
      for (const [key, value] of Object.entries(updateFields)) {
        job[key] = value
      }
    })
}

export const getNextImageDetails = async (timestamp: number) => {
  return await db.completed.where('timestamp').above(timestamp).limit(1).first()
}

export const getPrevImageDetails = async (timestamp: number) => {
  return await db.completed
    .where('timestamp')
    .below(timestamp)
    .reverse()
    .limit(1)
    .first()
}

export const deleteCompletedImage = async (jobId: string) => {
  await db.completed.where('jobId').equals(jobId).delete()
}

export const deleteCompletedImageById = async (id: number) => {
  await db.completed.where('id').equals(id).delete()
}

export const imageCount = async () => {
  return await db.completed.count()
}

export const initDb = () => {
  // This does nothing other than to ensure this module is loaded and ready.
  // console.log(`Database loaded`)
}

declare const window: any
if (typeof window !== 'undefined') {
  window._artbotDb = db
  window._artbotDb.getImageDetails = getImageDetails
  window._artbotDb.imageCount = imageCount
}
