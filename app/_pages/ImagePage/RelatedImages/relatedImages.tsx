/* eslint-disable @next/next/no-img-element */
import useScrollToLocation from 'app/_hooks/useScrollToLocation'
import GalleryImageLink from 'app/_pages/ImagesPage/GalleryImageLink'
import React from 'react'
import { useCallback } from 'react'
import LazyLoad from 'app/_components/LazyLoad'
import { trackEvent } from 'app/_api/telemetry'
import useComponentState from 'app/_hooks/useComponentState'
import { useWindowSize } from 'app/_hooks/useWindowSize'
import { bulkDeleteImages } from 'app/_utils/db'
import MenuButton from 'app/_components/MenuButton'
import PageTitle from 'app/_components/PageTitle'
import useRelatedImageModal from './useRelatedImageModal'
import { useModal } from '@ebay/nice-modal-react'
import { IconCircleCheck, IconHeart, IconTrash } from '@tabler/icons-react'
import ConfirmationModal from 'app/_modules/ConfirmationModal'
import FloatingActionButton from 'app/_components/FloatingActionButton/floatingActionButton'
import TextButton from 'app/_components/TextButton'
import MasonryLayout from 'app/_modules/MasonryLayout'

const RelatedImages = ({
  imageId,
  parentJobId,
  images = [],
  onModalOpen = () => {},
  updateRelatedImages = () => {}
}: {
  imageId: string
  parentJobId: string
  images: Array<any>
  onModalOpen: (value: boolean) => void
  updateRelatedImages: (parentJobId: string) => void
}) => {
  const confirmationModal = useModal(ConfirmationModal)
  useScrollToLocation()
  const size = useWindowSize()
  const [componentState, setComponentState] = useComponentState({
    deleteMode: false,
    deleteSelection: [],
    initialIndexJobId: 0
  })

  const [showImageModal] = useRelatedImageModal()

  let imageColumns = 2
  if ((size?.width ?? 0) > 1280) {
    imageColumns = 4
  } else if ((size?.width ?? 0) > 800) {
    imageColumns = 3
  }

  const handleDeleteImageClick = async () => {
    trackEvent({
      event: 'BULK_DELETE_CLICK',
      context: 'ImageDetailsPage',
      data: {
        totalImages: componentState.totalImages,
        numImagesDeleted: componentState.deleteSelection.length
      }
    })

    await bulkDeleteImages(componentState.deleteSelection)
    await updateRelatedImages(parentJobId)

    setComponentState({
      deleteMode: false,
      deleteSelection: []
    })
  }

  // TODO: FIXME:
  // const handleAfterDelete = useCallback(async () => {
  //   await updateRelatedImages(parentJobId)
  // }, [parentJobId, updateRelatedImages])

  const handleImageClick = useCallback(
    ({ e, id, jobId }: { e: React.MouseEvent; id: string; jobId: string }) => {
      let newArray: Array<string> = [...componentState.deleteSelection]
      if (componentState.deleteMode) {
        const index = newArray.indexOf(id)
        if (index >= 0) {
          newArray.splice(index, 1)
        } else {
          newArray.push(id)
        }
      } else {
        e.preventDefault()
        e.stopPropagation()

        onModalOpen(true)

        showImageModal({
          jobId,
          images
        })
      }

      setComponentState({ deleteSelection: newArray })
    },
    [
      componentState.deleteMode,
      componentState.deleteSelection,
      images,
      onModalOpen,
      setComponentState,
      showImageModal
    ]
  )

  const filteredImages = images.filter((image) => {
    return image.jobId !== imageId
  })

  if (filteredImages.length === 0) {
    return null
  }

  return (
    <div className="relative">
      {componentState.deleteMode && (
        <FloatingActionButton
          onClick={() => {
            if (componentState.deleteSelection.length > 0) {
              confirmationModal.show({
                multiImage: componentState.deleteSelection.length > 1,
                onConfirmClick: handleDeleteImageClick,
                closeModal: () => {
                  setComponentState({
                    deleteMode: false,
                    deleteSelection: []
                  })
                }
              })
            }
          }}
        >
          <IconTrash />
          DELETE ({componentState.deleteSelection.length})?
        </FloatingActionButton>
      )}
      <div className="flex flex-row w-full items-center">
        <div className="inline-block w-1/2">
          <PageTitle>Related images</PageTitle>
        </div>
        <div className="flex flex-row justify-end w-1/2 items-start h-[36px] relative gap-2">
          <MenuButton
            active={componentState.deleteMode}
            title="Select Images"
            onClick={() => {
              if (componentState.deleteMode) {
                setComponentState({ deleteMode: false, deleteSelection: [] })
              } else {
                setComponentState({
                  deleteMode: true
                })
              }
            }}
          >
            <IconCircleCheck size={24} />
          </MenuButton>
        </div>
      </div>
      <div className="flex flex-row w-full justify-between">
        {!componentState.deleteMode && (
          <div className="text-sm mb-2 text-teal-500">
            Showing {images.length} related images
          </div>
        )}
        {componentState.deleteMode && (
          <>
            <div className="text-sm mb-2 text-teal-500">
              selected ({componentState.deleteSelection.length})
            </div>
            <div className="flex max-w-[240px] flex-wrap justify-end gap-x-2 gap-y-1 sm:max-w-full">
              <TextButton
                onClick={() => {
                  setComponentState({ deleteMode: false, deleteSelection: [] })
                }}
                tabIndex={0}
              >
                cancel
              </TextButton>
              {/* <TextButton
              onClick={() => {
                handleSelectAll()
              }}
              tabIndex={0}
            >
              select all
            </TextButton>
            <TextButton onClick={handleDownloadClick} tabIndex={0}>
              download
            </TextButton> */}
              <TextButton
                color="red"
                onClick={() => {
                  if (componentState.deleteSelection.length > 0) {
                    confirmationModal.show({
                      multiImage: componentState.deleteSelection.length > 1,
                      onConfirmClick: handleDeleteImageClick,
                      closeModal: () => {
                        setComponentState({
                          deleteMode: false,
                          deleteSelection: []
                        })
                      }
                    })
                  }
                }}
                tabIndex={0}
              >
                delete
              </TextButton>
            </div>
          </>
        )}
      </div>
      <div className="mt-4 flex gap-y-2.5 flex-wrap gap-x-2.5">
        <a id="related-images"></a>
        <MasonryLayout columns={imageColumns} gap={8}>
          {filteredImages.map(
            (image: {
              id: string
              favorited: boolean
              jobId: string
              base64String: string
              thumbnail: string
              prompt: string
              timestamp: number
              seed: number
            }) => {
              return (
                <LazyLoad key={image.jobId}>
                  <div className="relative">
                    <GalleryImageLink
                      href={`/image/${image.jobId}`}
                      selecting={componentState.deleteMode}
                      onClick={(e) =>
                        handleImageClick({
                          e,
                          id: image.id,
                          jobId: image.jobId
                        })
                      }
                    >
                      <img
                        src={
                          'data:image/webp;base64,' +
                          (image.thumbnail || image.base64String)
                        }
                        style={{
                          borderRadius: '4px',
                          width: '100%',
                          display: 'block'
                        }}
                        alt={image.prompt}
                      />
                      {componentState.deleteMode &&
                        componentState.deleteSelection.indexOf(image.id) >=
                          0 && (
                          <div className="absolute inset-0 bg-[gray] opacity-60" />
                        )}
                      {componentState.deleteMode &&
                        componentState.deleteSelection.indexOf(image.id) ===
                          -1 && (
                          <IconCircleCheck className="absolute bottom-1 right-1" />
                        )}
                      {componentState.deleteMode &&
                        componentState.deleteSelection.indexOf(image.id) >=
                          0 && (
                          <IconCircleCheck
                            className="absolute bottom-1 right-1"
                            fill="blue"
                            stroke="white"
                          />
                        )}
                      {image.favorited && (
                        <IconHeart
                          className="absolute right-1 top-1"
                          fill="#14B8A6"
                          width={2}
                          size={32}
                        />
                      )}
                    </GalleryImageLink>
                  </div>
                </LazyLoad>
              )
            }
          )}
        </MasonryLayout>
      </div>
    </div>
  )
}

function areEqual(prevProps: any, nextProps: any) {
  const imageIdEqual = prevProps.imageId === nextProps.imageId
  const listEqual = prevProps.images === nextProps.images

  return imageIdEqual && listEqual
}

export default React.memo(RelatedImages, areEqual)
