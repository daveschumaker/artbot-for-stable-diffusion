'use client'
import { libraryStorage } from 'app/_backup/platform'

import { useSwipeable } from 'react-swipeable'
import Head from 'next/head'
import React, {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useState
} from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import GalleryImageLink from 'app/_pages/ImagesPage/GalleryImageLink'
import LazyLoad from 'app/_components/LazyLoad'

import useGalleryImageModal from 'app/_pages/ImagesPage/useGalleryImageModal'

import PageTitle from 'app/_components/PageTitle'
import { bulkDeleteImages, fetchGalleryPage } from 'app/_utils/db'
import { trackEvent } from 'app/_api/telemetry'
import { useWindowSize } from 'app/_hooks/useWindowSize'
import MenuButton from 'app/_components/MenuButton'
import useComponentState from 'app/_hooks/useComponentState'
import { showErrorToast } from 'app/_utils/notificationUtils'
import { useEffectOnce } from 'app/_hooks/useEffectOnce'
import AppSettings from 'app/_data-models/AppSettings'
import { useStore } from 'statery'
import { appInfoStore } from 'app/_store/appStore'
import TooltipComponent from 'app/_components/TooltipComponent'
import isMobile from 'is-mobile'
import { useModal } from '@ebay/nice-modal-react'
import {
  IconCircleCheck,
  IconDotsVertical,
  IconFilter,
  IconHeart,
  IconTrash
} from '@tabler/icons-react'
import ConfirmationModal from 'app/_modules/ConfirmationModal'
import FloatingActionButton from 'app/_components/FloatingActionButton/floatingActionButton'
import Modal from 'app/_modules/Modal'
import SpinnerV2 from 'app/_components/Spinner'
import DropDownMenu, {
  DropDownMenuSeparator
} from 'app/_components/DropDownMenu/dropDownMenu'
import DropDownMenuItem from 'app/_components/DropDownMenuItem'
import TextButton from 'app/_components/TextButton'
import MasonryLayout from 'app/_modules/MasonryLayout'
import ImageSquare from 'app/_modules/ImageSquare'
import Pagination from 'app/_components/Pagination'
import Image from './Image'

const ImagesPage = () => {
  const confirmationModal = useModal(ConfirmationModal)
  const LIMIT = AppSettings.get('imagesPerPage') || 50

  const router = useRouter()
  const searchParams = useSearchParams()
  const size = useWindowSize()
  const { imageDetailsModalOpen: isImageModalOpen } = useStore(appInfoStore)
  const [savedSort] = useState(() => libraryStorage.getItem('imagePageSort'))
  const [initialLayout] = useState(() => libraryStorage.getItem('showLayout'))
  const model = searchParams?.get('model') || ''
  const filterMode = searchParams?.get('filter') || (model ? 'model' : 'all')
  const sortMode = searchParams?.get('sort') || savedSort || 'new'
  const requestedOffset = Number(searchParams?.get('offset'))
  const offset =
    Number.isSafeInteger(requestedOffset) && requestedOffset > 0
      ? requestedOffset
      : 0
  const [revision, refresh] = useReducer((n: number) => n + 1, 0)
  const showImageModal = useGalleryImageModal(refresh)
  const pageQuery = useMemo(
    () => ({
      limit: LIMIT,
      offset,
      sort: sortMode,
      filterType: filterMode,
      model
    }),
    [LIMIT, offset, sortMode, filterMode, model]
  )
  const [componentState, setComponentState] = useComponentState({
    deleteMode: false,
    deleteSelection: [],
    showDownloadModal: false,
    layoutMode: initialLayout || 'layout',
    showFilterMenu: false,
    showLayoutMenu: false,
    totalImages: 0,
    images: [],
    loadedQuery: null,
    loadFailed: false
  })
  const isLoading = componentState.loadedQuery !== pageQuery

  // One query per URL change. Ignore a late scan if the user has already
  // changed filters or left the gallery.
  useEffect(() => {
    let active = true
    fetchGalleryPage(pageQuery)
      .then(({ images, totalImages }) => {
        if (!active) return
        if (offset && offset >= totalImages) {
          const query = new URLSearchParams(window.location.search)
          const last = Math.max(0, Math.ceil(totalImages / LIMIT) - 1) * LIMIT
          if (last) query.set('offset', String(last))
          else query.delete('offset')
          router.replace(`/images?${query}`)
          return
        }
        setComponentState({
          images,
          totalImages,
          loadedQuery: pageQuery,
          loadFailed: false
        })
      })
      .catch(() => {
        if (!active) return
        setComponentState({
          loadedQuery: pageQuery,
          loadFailed: true,
          images: [],
          totalImages: 0
        })
      })
    return () => {
      active = false
    }
  }, [LIMIT, offset, pageQuery, revision, router, setComponentState])

  const handleDeleteImageClick = useCallback(async () => {
    await bulkDeleteImages(componentState.deleteSelection)
    setComponentState({ deleteMode: false, deleteSelection: [] })
    confirmationModal.remove()
    refresh()
  }, [componentState.deleteSelection, confirmationModal, setComponentState])

  const changeFilter = (filter: string) => {
    const query = new URLSearchParams(searchParams?.toString())
    query.delete('model')
    query.delete('offset')
    if (filter === 'all') query.delete('filter')
    else query.set('filter', filter)
    router.push(`/images?${query}`)
  }

  const changeSort = (sort: 'new' | 'old') => {
    libraryStorage.setItem('imagePageSort', sort)
    const query = new URLSearchParams(searchParams?.toString())
    query.set('sort', sort)
    router.push(`/images?${query}`)
    trackEvent({
      event: 'MENU_CLICK',
      action: `sort_${sort}`,
      context: '/pages/images'
    })
  }

  const currentPage = Math.floor(offset / LIMIT) + 1
  const handlePageClick = useCallback(
    (page: number) => {
      const next = (page - 1) * LIMIT
      if (isImageModalOpen || next < 0 || next >= componentState.totalImages)
        return
      const query = new URLSearchParams(searchParams?.toString())
      query.set('offset', String(next))
      window.scrollTo(0, 0)
      router.push(`/images?${query}`)
    },
    [LIMIT, componentState.totalImages, isImageModalOpen, router, searchParams]
  )

  const handleLoadMore = useCallback(
    (direction: 'prev' | 'next') => {
      const page = currentPage + (direction === 'prev' ? -1 : 1)
      if (page < 1 || (page - 1) * LIMIT >= componentState.totalImages) return
      trackEvent({
        event: 'LOAD_MORE_IMAGES_CLICK',
        context: '/pages/images',
        data: { range: `${direction} - ${(page - 1) * LIMIT}` }
      })
      handlePageClick(page)
    },
    [LIMIT, currentPage, componentState.totalImages, handlePageClick]
  )

  const handlers = useSwipeable({
    onSwipedLeft: () => {
      if (!isImageModalOpen && AppSettings.get('enableGallerySwipe') !== false)
        handleLoadMore('next')
    },
    onSwipedRight: () => {
      if (!isImageModalOpen && AppSettings.get('enableGallerySwipe') !== false)
        handleLoadMore('prev')
    },
    preventScrollOnSwipe: true,
    swipeDuration: 250,
    trackTouch: true,
    delta: 35
  })

  let defaultStyle = `flex gap-y-3 mt-4 relative`

  if (
    componentState.layoutMode === 'grid' ||
    componentState.layoutMode === 'layout'
  ) {
    defaultStyle += ` flex-wrap gap-x-3 justify-center md:justify-start`
  } else {
    defaultStyle += ` flex-col justify-center`
  }

  const currentOffset = offset + 1
  const maxOffset = Math.min(offset + LIMIT, componentState.totalImages)

  let imageColumns = 2
  if ((size?.width ?? 0) > 1280) {
    imageColumns = 4
  } else if ((size?.width ?? 0) > 800) {
    imageColumns = 3
  }

  const handleImageClick = useCallback(
    (e: any, id: string, jobId: string) => {
      let newArray: Array<string> = [...componentState.deleteSelection]
      if (componentState.deleteMode) {
        const index = newArray.indexOf(id)
        if (index >= 0) {
          newArray.splice(index, 1)
        } else {
          newArray.push(id)
        }

        setComponentState({ deleteSelection: newArray })
      } else {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        e.stopPropagation()

        showImageModal({
          images: componentState.images,
          jobId
        })
      }
    },
    [
      componentState.deleteMode,
      componentState.deleteSelection,
      componentState.images,
      setComponentState,
      showImageModal
    ]
  )

  const handleDownloadClick = async () => {
    if (componentState.deleteSelection.length === 0) {
      return
    }

    setComponentState({ showDownloadModal: true })

    const imagesToDownload: Array<any> = []

    componentState.deleteSelection.forEach((id: number) => {
      componentState.images.filter(async (image: any) => {
        if (image.id === id) {
          imagesToDownload.push(image)
        }
      })
    })

    try {
      const { downloadImages } = await import('app/_utils/imageUtils')
      await downloadImages({ imageArray: imagesToDownload })
    } catch (error) {
      showErrorToast({
        message: 'Unable to download images. ' + (error as Error).message
      })
      return
    } finally {
      setComponentState({ showDownloadModal: false })
    }
    trackEvent({
      event: 'BULK_FILE_DOWNLOAD',
      context: '/pages/images',
      data: {
        numImages: componentState.deleteSelection.length
      }
    })

    setComponentState({
      deleteMode: false,
      deleteSelection: []
    })
  }

  const handleSelectAll = () => {
    let delArray: Array<string> = [...componentState.deleteSelection]

    componentState.images.forEach((image: { id: string }) => {
      if (delArray.indexOf(image.id) === -1) {
        delArray.push(image.id)
      }
    })

    setComponentState({
      deleteSelection: delArray
    })
  }

  const handleFilterButtonClick = useCallback(() => {
    if (componentState.showFilterMenu) {
      setComponentState({ showFilterMenu: false })
    } else {
      setComponentState({
        showFilterMenu: true,
        showLayoutMenu: false
      })
    }
  }, [componentState.showFilterMenu, setComponentState])

  useEffect(() => {
    const handleKeyPress = (e: KeyboardEvent) => {
      if (componentState.deleteMode && e.key === 'Escape') {
        setComponentState({
          deleteMode: false,
          deleteSelection: []
        })
        confirmationModal.remove()
      }

      if (componentState.deleteMode && e.keyCode === 13) {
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
      } else if (!isImageModalOpen && e.key === 'ArrowLeft') {
        handleLoadMore('prev')
      } else if (!isImageModalOpen && e.key === 'ArrowRight') {
        handleLoadMore('next')
      }
    }
    window.addEventListener('keydown', handleKeyPress)
    return () => window.removeEventListener('keydown', handleKeyPress)
  }, [
    componentState.deleteMode,
    componentState.deleteSelection.length,
    confirmationModal,
    handleDeleteImageClick,
    handleLoadMore,
    isImageModalOpen,
    setComponentState
  ])

  useEffectOnce(() => {
    trackEvent({
      event: 'PAGE_VIEW',
      context: '/pages/images'
    })
  })

  const countDescriptor = () => {
    const descriptorMap = {
      model: `"${searchParams?.get('model') || ''}" `,
      favorited: 'favorite ',
      unfavorited: 'unfavorited ',
      upscaled: 'upscaled ',
      text2img: 'text2img ',
      img2img: 'img2img ',
      inpainting: 'inpainted '
    }

    return descriptorMap[filterMode as keyof typeof descriptorMap]
  }

  return (
    <div className="relative" {...handlers}>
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
          DELETE
          {componentState.deleteSelection.length > 0
            ? ` (${componentState.deleteSelection.length})?`
            : '?'}
        </FloatingActionButton>
      )}
      {componentState.showDownloadModal && (
        <Modal visible={true}>
          <>
            Downloading images
            <div className="flex flex-row w-full mt-4 mb-4 text-sm">
              Processing selected images for download and converting to{' '}
              {AppSettings.get('imageDownloadFormat') || 'JPG'}s. Please wait.
            </div>
            <div className="flex flex-row justify-center w-full">
              <SpinnerV2 />
            </div>
          </>
        </Modal>
      )}
      <Head>
        <title>Your images - ArtBot for Stable Diffusion</title>
        <meta name="twitter:title" content="ArtBot - Your images" />
      </Head>
      <div className="flex flex-row items-center w-full">
        <div className="inline-block w-1/2">
          <PageTitle>Your images</PageTitle>
        </div>
        <div className="flex flex-row justify-end w-1/2 items-start h-[38px] relative gap-2">
          <MenuButton
            active={componentState.deleteMode}
            title="Select Images"
            onClick={() => {
              if (componentState.deleteMode) {
                setComponentState({ deleteMode: false, deleteSelection: [] })
              } else {
                setComponentState({
                  deleteMode: true,
                  showFilterMenu: false,
                  showLayoutMenu: false
                })
              }
            }}
          >
            <IconCircleCheck size={24} />
          </MenuButton>
          <div className="relative">
            <MenuButton
              active={componentState.showFilterMenu}
              title="Filter images"
              onClick={handleFilterButtonClick}
            >
              <IconFilter />
            </MenuButton>
            {componentState.showFilterMenu && (
              <DropDownMenu
                handleClose={() => {
                  setComponentState({
                    showFilterMenu: false
                  })
                }}
              >
                <DropDownMenuItem onClick={() => changeFilter('all')}>
                  Show all images
                </DropDownMenuItem>
                <DropDownMenuItem onClick={() => changeFilter('favorited')}>
                  Show favorited
                </DropDownMenuItem>
                <DropDownMenuItem onClick={() => changeFilter('unfavorited')}>
                  Show unfavorited
                </DropDownMenuItem>
                <DropDownMenuItem onClick={() => changeFilter('upscaled')}>
                  Show upscaled
                </DropDownMenuItem>
                <DropDownMenuSeparator />
                <DropDownMenuItem onClick={() => changeFilter('text2img')}>
                  text2img
                </DropDownMenuItem>
                <DropDownMenuItem onClick={() => changeFilter('img2img')}>
                  img2img
                </DropDownMenuItem>
                <DropDownMenuItem onClick={() => changeFilter('inpainting')}>
                  inpainting
                </DropDownMenuItem>
              </DropDownMenu>
            )}
          </div>
          <MenuButton
            active={componentState.showLayoutMenu}
            title="Change layout"
            onClick={() => {
              if (componentState.showLayoutMenu) {
                setComponentState({
                  showLayoutMenu: false
                })
              } else {
                setComponentState({
                  showFilterMenu: false,
                  showLayoutMenu: true
                })
              }
            }}
          >
            <IconDotsVertical size={24} />
          </MenuButton>
          {componentState.showLayoutMenu && (
            <DropDownMenu
              handleClose={() => {
                setComponentState({ showLayoutMenu: false })
              }}
            >
              {/* <MenuItem>Select images...</MenuItem>
                <DropDownMenuSeparator /> */}
              <DropDownMenuItem
                onClick={() => {
                  setComponentState({
                    layoutMode: 'grid'
                  })
                  libraryStorage.setItem('showLayout', 'grid')
                  trackEvent({
                    event: `MENU_CLICK`,
                    action: 'grid_view',
                    context: '/pages/images'
                  })
                }}
              >
                Square Grid
              </DropDownMenuItem>
              <DropDownMenuItem
                onClick={() => {
                  setComponentState({
                    layoutMode: 'layout'
                  })
                  libraryStorage.setItem('showLayout', 'layout')
                  trackEvent({
                    event: `MENU_CLICK`,
                    action: 'layout_view',
                    context: '/pages/images'
                  })
                }}
              >
                Dynamic Layout
              </DropDownMenuItem>
              <DropDownMenuSeparator />
              <DropDownMenuItem onClick={() => changeSort('new')}>
                Sort by Newest
              </DropDownMenuItem>
              <DropDownMenuItem onClick={() => changeSort('old')}>
                Sort by Oldest
              </DropDownMenuItem>
            </DropDownMenu>
          )}
        </div>
      </div>
      <div className="mb-2 text-sm">
        <strong>Important:</strong> All images persist within your local browser
        cache and are not stored on a remote server. Clearing your cache will{' '}
        <strong>delete</strong> all images.
      </div>
      <div className="flex flex-row justify-between w-full">
        {!isLoading &&
          !componentState.deleteMode &&
          componentState.totalImages > 0 && (
            <div className="mb-2 text-sm text-teal-500">
              Showing {currentOffset} - {maxOffset} of{' '}
              <strong>{componentState.totalImages}</strong> {countDescriptor()}
              images {sortMode === 'new' && `(↓ newest)`}
              {sortMode === 'old' && `(↓ oldest)`}
            </div>
          )}
        {componentState.deleteMode && (
          <>
            <div className="mb-2 text-sm text-teal-500">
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
              <TextButton
                onClick={() => {
                  handleSelectAll()
                }}
                tabIndex={0}
              >
                select all
              </TextButton>
              <TextButton onClick={handleDownloadClick} tabIndex={0}>
                download
              </TextButton>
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
      {!isLoading && componentState.loadFailed && (
        <div role="alert">
          Unable to load your images.{' '}
          <button onClick={refresh}>Try again</button>
        </div>
      )}
      {!isLoading &&
        !componentState.loadFailed &&
        componentState.images.length === 0 &&
        filterMode !== 'all' && (
          <div className="mt-2 mb-2">
            No {countDescriptor()} images found for this filter.{' '}
            <Link
              href="/images"
              className="text-cyan-400"
              onClick={() => {
                setComponentState({
                  deleteMode: false,
                  showFilterMenu: false,
                  showLayoutMenu: false
                })
              }}
            >
              Reset filter and show all images.
            </Link>
          </div>
        )}
      {!isLoading &&
        !componentState.loadFailed &&
        componentState.images.length === 0 &&
        filterMode === 'all' && (
          <div className="mt-2 mb-2">
            You haven&apos;t created any images yet.{' '}
            <Link href="/" className="text-cyan-400">
              Why not create something?
            </Link>
          </div>
        )}

      {isLoading && (
        <div style={{ height: '100vh' }}>
          <SpinnerV2 />
        </div>
      )}

      {!isLoading && componentState.totalImages > LIMIT && (
        <Pagination
          currentPage={currentPage}
          totalCount={componentState.totalImages}
          pageSize={LIMIT}
          onPageChange={handlePageClick}
        />
      )}

      <div className={defaultStyle}>
        {!isLoading &&
          componentState.images.length > 0 &&
          componentState.layoutMode === 'layout' && (
            <MasonryLayout columns={imageColumns} gap={8}>
              {componentState.images.map(
                (image: {
                  id: string
                  favorited: boolean
                  jobId: string
                  base64String: string
                  thumbnail: string
                  prompt: string
                  timestamp: number
                  seed: number
                  sampler: string
                  models: Array<string>
                }) => {
                  return (
                    <LazyLoad key={image.jobId}>
                      <div className="relative">
                        <GalleryImageLink
                          href={`/image/${image.jobId}`}
                          selecting={componentState.deleteMode}
                          onClick={(e) =>
                            handleImageClick(e, image.id, image.jobId)
                          }
                          tabIndex={0}
                        >
                          {!isMobile() && (
                            <TooltipComponent
                              hideIcon
                              tooltipId={'image_' + image.id}
                            >
                              <div
                                className="font-mono text-xs"
                                style={{
                                  overflowWrap: 'break-word',
                                  wordBreak: 'break-word'
                                }}
                              >
                                <div className="mb-2">{image.prompt}</div>
                                {image.models &&
                                  Array.isArray(image.models) && (
                                    <div>Model: {image.models[0]}</div>
                                  )}
                                <div>Sampler: {image.sampler}</div>
                              </div>
                            </TooltipComponent>
                          )}
                          <Image
                            id={'image_' + image.id}
                            imageJob={image}
                            style={{
                              borderRadius: '4px',
                              display: 'block',
                              maxWidth: '300px',
                              width: '100%'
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
                              width={1}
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
          )}
        {!isLoading &&
          componentState.images.length > 0 &&
          componentState.layoutMode === 'grid' && (
            <>
              {componentState.images.map(
                (image: {
                  id: string
                  jobId: string
                  base64String: string
                  thumbnail: string
                  prompt: string
                  timestamp: number
                  seed: number
                  favorited: boolean
                  sampler: string
                  models: Array<string>
                }) => {
                  return (
                    <LazyLoad key={image.jobId}>
                      <div className="relative">
                        <GalleryImageLink
                          href={`/image/${image.jobId}`}
                          selecting={componentState.deleteMode}
                          onClick={(e) =>
                            handleImageClick(e, image.id, image.jobId)
                          }
                          tabIndex={0}
                        >
                          {!isMobile() && (
                            <TooltipComponent tooltipId={'image_' + image.id}>
                              <div
                                className="font-mono text-xs"
                                style={{
                                  overflowWrap: 'break-word',
                                  wordBreak: 'break-word'
                                }}
                              >
                                <div className="mb-2">{image.prompt}</div>
                                <div>Model: {image.models[0]}</div>
                                <div>Sampler: {image.sampler}</div>
                              </div>
                            </TooltipComponent>
                          )}
                          <ImageSquare
                            id={'image_' + image.id}
                            imageDetails={image}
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
                              width={1}
                              size={32}
                            />
                          )}
                        </GalleryImageLink>
                      </div>
                    </LazyLoad>
                  )
                }
              )}
            </>
          )}
      </div>

      {!isLoading && componentState.totalImages > LIMIT && (
        <Pagination
          currentPage={currentPage}
          totalCount={componentState.totalImages}
          pageSize={LIMIT}
          onPageChange={handlePageClick}
        />
      )}
    </div>
  )
}

export default ImagesPage
