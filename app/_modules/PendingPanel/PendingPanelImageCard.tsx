/* eslint-disable @next/next/no-img-element */
import { JobStatus } from '_types'
import styles from './pendingPanel.module.css'
import {
  deleteCompletedImage,
  deleteImageFromDexie,
  getImageDetails,
  getPendingJobDetails,
  updateCompletedJobByJobId
} from 'app/_utils/db'
import {
  setImageDetailsModalOpen,
  updateAdEventTimestamp
} from 'app/_store/appStore'
import NiceModal from '@ebay/nice-modal-react'
import placeholderImage from '../../../public/placeholder.gif'

import clsx from 'clsx'
import {
  deletePendingJob,
  getPendingJob,
  updatePendingJobV2
} from 'app/_controllers/pendingJobsCache'
import { cancelPendingJob } from 'app/_utils/batchJobs'
import {
  batchProgress,
  batchRecoveryLabel,
  isBatchRequest
} from 'app/_utils/batchRequests'
import {
  IconAlertTriangle,
  IconHeart,
  IconPhotoUp,
  IconTrash,
  IconX
} from '@tabler/icons-react'
import SpinnerV2 from 'app/_components/Spinner'
import React, { useEffect, useState } from 'react'
import { usePendingCardPreview } from './usePendingCardPreview'
import FlexRow from 'app/_components/FlexRow'
import { base64toBlobUrl } from 'app/_utils/imageUtils'

const PendingPanelImageCard = React.memo(({ imageJob }: { imageJob: any }) => {
  const [favorited, setFavorited] = useState(imageJob.favorited)

  const [imageSrc, setImageSrc] = useState<string | undefined>()

  const recoveryLabel = batchRecoveryLabel(imageJob)
  const serverHasJob =
    imageJob.jobStatus === JobStatus.Queued ||
    imageJob.jobStatus === JobStatus.Processing ||
    imageJob.jobStatus === JobStatus.Requested

  const handleDeleteImage = async (jobId: string, e: any) => {
    e.stopPropagation()

    await deleteImageFromDexie(jobId)
    await deleteCompletedImage(jobId)
    deletePendingJob(jobId)
  }

  const handleFavClick = (jobId: string, e: any) => {
    const updateFavorite = !favorited
    e.stopPropagation()
    const job = getPendingJob(jobId)

    job.favorited = updateFavorite
    setFavorited(updateFavorite)
    updatePendingJobV2(job)
    updateCompletedJobByJobId(job.jobId, {
      favorited: updateFavorite
    })
  }

  const hideFromPending = (job: any, e: any) => {
    e.stopPropagation()
    cancelPendingJob(job, true)
  }

  const preview = usePendingCardPreview(imageJob)
  useEffect(() => {
    let active = true
    let url: string | undefined
    if (preview)
      base64toBlobUrl(preview).then((result) => {
        if (!result) return
        url = result
        if (active) setImageSrc(result)
        else URL.revokeObjectURL(result)
      })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [preview])

  return (
    <div className={styles.PendingJobCard} key={imageJob.jobId}>
      <div
        className={styles.imageContainer}
        onClick={async () => {
          if (imageJob.jobStatus === JobStatus.Done) {
            const [{ default: ImageModal }, imageDetails] = await Promise.all([
              import('../ImageModal'),
              getImageDetails(imageJob.jobId)
            ])
            setImageDetailsModalOpen(true)

            NiceModal.show(ImageModal, {
              handleClose: () => {
                updateAdEventTimestamp()
                NiceModal.remove(ImageModal)
              },
              imageDetails
            })
          } else {
            const [
              { default: AwesomeModalWrapper },
              { default: PendingImageModal },
              imageDetails
            ] = await Promise.all([
              import('../AwesomeModal'),
              import('./PendingImageModal'),
              getPendingJobDetails(imageJob.jobId)
            ])

            NiceModal.show(AwesomeModalWrapper, {
              children: <PendingImageModal imageDetails={imageDetails} />,
              label: 'Pending image',
              handleClose: () => {
                updateAdEventTimestamp()
                NiceModal.remove(AwesomeModalWrapper)
              },
              style: { maxWidth: '768px' }
            })
          }
        }}
      >
        {imageJob.jobStatus === JobStatus.Done && (
          <div
            className={clsx(
              styles.FavButton,
              imageJob.favorited && styles.favorited
            )}
            onClick={(e) => handleFavClick(imageJob.jobId, e)}
          >
            <IconHeart
              fill={favorited ? 'red' : 'rgb(0,0,0,0)'}
              color="white"
              size={26}
              stroke={1}
            />
          </div>
        )}
        <button
          type="button"
          aria-label={
            imageJob.jobStatus === JobStatus.Done
              ? 'Dismiss finished image'
              : 'Remove pending job'
          }
          className={styles.CloseButton}
          onClick={(e) => hideFromPending(imageJob, e)}
        >
          <IconX color="white" stroke={1} />
        </button>
        {imageJob.jobStatus === JobStatus.Done && (
          <div
            className={styles.TrashButton}
            onClick={(e) => handleDeleteImage(imageJob.jobId, e)}
          >
            <IconTrash color="white" stroke={1} />
          </div>
        )}
        {imageJob.jobStatus !== JobStatus.Done && (
          <img
            alt="Pending image"
            src={placeholderImage.src}
            height={imageJob.height}
            width={imageJob.width}
            style={{ borderRadius: '4px' }}
          />
        )}
        {serverHasJob && <SpinnerV2 style={{ position: 'absolute' }} />}
        {imageJob.jobStatus === JobStatus.Waiting && (
          <IconPhotoUp
            color="white"
            stroke={1.5}
            size={36}
            style={{ position: 'absolute' }}
          />
        )}
        {imageJob.jobStatus === JobStatus.Error && (
          <IconAlertTriangle
            color="rgb(234 179 8)"
            size={36}
            stroke={1}
            style={{ position: 'absolute' }}
          />
        )}
        {imageJob.jobStatus === JobStatus.Done && (
          <img
            alt="Completed image"
            src={imageSrc || placeholderImage.src}
            height={imageJob.height}
            width={imageJob.width}
            style={{ borderRadius: '4px', cursor: 'pointer' }}
          />
        )}
        {imageJob.jobStatus !== JobStatus.Done && (
          <div className={styles.ImageStatus}>
            {recoveryLabel && <div role="status">{recoveryLabel}</div>}
            {!recoveryLabel && imageJob.jobStatus === JobStatus.Waiting && (
              <div>Preparing image request...</div>
            )}
            {!recoveryLabel && imageJob.jobStatus === JobStatus.Requested && (
              <>Job requested...</>
            )}
            {!recoveryLabel && imageJob.jobStatus === JobStatus.Queued && (
              <>
                <div>
                  Job queued...{' '}
                  {imageJob.wait_time
                    ? `(~${Number(imageJob.wait_time)}s)`
                    : ''}
                </div>
                {!imageJob.wait_time && <div>(Estimating time remaining)</div>}
                {Number(imageJob.queue_position) > 0 && (
                  <div>Queue position: {Number(imageJob.queue_position)}</div>
                )}
              </>
            )}
            {!recoveryLabel && imageJob.jobStatus === JobStatus.Processing && (
              <>
                <div>
                  Processing...{' '}
                  {imageJob.wait_time
                    ? `(~${Number(imageJob.wait_time)}s)`
                    : ''}
                </div>
                {!imageJob.wait_time && <div>(Finishing up generation)</div>}
              </>
            )}
            {isBatchRequest(imageJob) &&
              imageJob.jobStatus !== JobStatus.Error && (
                <div>
                  {imageJob.batchSavedIds?.length ?? 0} of {imageJob.batchSize}{' '}
                  images saved
                </div>
              )}
            {batchProgress(imageJob) && <div>{batchProgress(imageJob)}</div>}
            {imageJob.jobStatus === JobStatus.Error && (
              <>
                <div className="font-[700]">Error</div>
                <div className="px-2 text-xs">{imageJob.errorMessage}</div>
              </>
            )}
            {!recoveryLabel &&
              imageJob.jobStatus === JobStatus.Queued &&
              imageJob.is_possible === false && (
                <FlexRow gap={2}>⚠️ No workers for this job</FlexRow>
              )}
          </div>
        )}
      </div>
    </div>
  )
})

PendingPanelImageCard.displayName = 'PendingPanelImageCard'
export default PendingPanelImageCard
