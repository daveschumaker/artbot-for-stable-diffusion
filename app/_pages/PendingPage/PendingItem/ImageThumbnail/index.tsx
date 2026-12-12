import SpinnerV2 from 'app/_components/Spinner'
import { usePendingCardPreview } from 'app/_modules/PendingPanel/usePendingCardPreview'
import styles from './component.module.css'
import { JobStatus } from '_types'
import clsx from 'clsx'
import ImageSquare from 'app/_modules/ImageSquare'
import { IconAlertTriangle, IconPhotoUp } from '@tabler/icons-react'

export default function ImageThumbnail({
  jobDetails,
  onImageClick = () => {},
  serverHasJob
}: {
  jobDetails: any
  onImageClick: (jobId: string) => any
  serverHasJob: boolean
}) {
  const { jobId } = jobDetails
  const preview = usePendingCardPreview(jobDetails)

  return (
    <div className={styles.MobileImagesView}>
      <div className={clsx(styles.ImageWrapper)}>
        {serverHasJob || jobDetails.jobStatus === JobStatus.Requested ? (
          <SpinnerV2 />
        ) : null}
        {jobDetails.jobStatus === JobStatus.Done && (
          <div
            onClick={() => onImageClick(jobId)}
            style={{ cursor: 'pointer' }}
          >
            {preview && (
              <ImageSquare
                imageDetails={{ ...jobDetails, thumbnail: preview }}
                size={100}
              />
            )}
          </div>
        )}
        {jobDetails.jobStatus === JobStatus.Waiting && (
          <IconPhotoUp size={48} />
        )}
        {jobDetails.jobStatus === JobStatus.Error && (
          <IconAlertTriangle size={48} color="rgb(234 179 8)" stroke={1} />
        )}
      </div>
    </div>
  )
}
