'use client'
import { libraryStorage } from 'app/_backup/platform'
import { useLibraryReady } from 'app/_providers/LibraryRecovery'
import { useStartupReady } from 'app/_providers/StartupSync'

import { useSwipeable } from 'react-swipeable'
import Head from 'next/head'
import React, { useCallback, useEffect, useReducer, useState } from 'react'
import Link from 'next/link'
import GalleryTiles from './GalleryTiles'
import useGalleryPage from './useGalleryPage'
import useGalleryImageModal from 'app/_pages/ImagesPage/useGalleryImageModal'

import PageTitle from 'app/_components/PageTitle'
import { bulkDeleteImages, selectedGalleryImages } from 'app/_utils/db'
import { db } from 'app/_db/dexie'
import { onGalleryChange, prepareGalleryFilters } from 'app/_db/galleryIndex'
import { trackEvent } from 'app/_api/telemetry'
import MenuButton from 'app/_components/MenuButton'
import useComponentState from 'app/_hooks/useComponentState'
import { showErrorToast } from 'app/_utils/notificationUtils'
import { useEffectOnce } from 'app/_hooks/useEffectOnce'
import AppSettings from 'app/_data-models/AppSettings'
import { useStore } from 'statery'
import { appInfoStore } from 'app/_store/appStore'
import { useModal } from '@ebay/nice-modal-react'
import {
  IconCircleCheck,
  IconDotsVertical,
  IconFilter,
  IconTrash
} from '@tabler/icons-react'
import ConfirmationModal from 'app/_modules/ConfirmationModal'
import FloatingActionButton from 'app/_components/FloatingActionButton/floatingActionButton'
import Modal from 'app/_modules/Modal'
import SpinnerV2 from 'app/_components/Spinner/spinner'
import DropDownMenu, {
  DropDownMenuSeparator
} from 'app/_components/DropDownMenu/dropDownMenu'
import DropDownMenuItem from 'app/_components/DropDownMenuItem'
import TextButton from 'app/_components/TextButton'
import Pagination from 'app/_components/Pagination'

const emptyImages: never[] = []

// Let the route module start its guarded read during hydration. Only the
// public heading can render until library recovery has finished.
export default function ImagesPage() {
  const ready = useLibraryReady()
  return ready ? <Gallery /> : <PageTitle>Your images</PageTitle>
}

const Gallery = () => {
  const confirmationModal = useModal(ConfirmationModal)
  const LIMIT = AppSettings.get('imagesPerPage') || 50

  const { imageDetailsModalOpen: isImageModalOpen } = useStore(appInfoStore)
  const [savedSort] = useState(() => libraryStorage.getItem('imagePageSort'))
  const [initialLayout] = useState(() => libraryStorage.getItem('showLayout'))
  const [revision, refresh] = useReducer((n: number) => n + 1, 0)
  const showImageModal = useGalleryImageModal(refresh)
  const {
    search,
    navigate,
    page,
    loading: isLoading,
    changingFilter,
    displayed
  } = useGalleryPage(LIMIT, savedSort, revision)
  useStartupReady(!!page)
  const { offset, sort: sortMode, filterType: filterMode, model } = displayed
  const {
    images = emptyImages,
    totalImages = 0,
    loadFailed = false
  } = page ?? {}

  const [componentState, setComponentState] = useComponentState({
    deleteMode: false,
    deleteSelection: [],
    showDownloadModal: false,
    layoutMode: initialLayout || 'layout',
    showFilterMenu: false,
    showLayoutMenu: false
  })

  useEffect(() => {
    // The viewer refreshes the gallery once on close.
    if (isImageModalOpen) return
    let frame = 0
    const unsubscribe = onGalleryChange(db, () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        refresh()
      })
    })
    return () => {
      unsubscribe()
      cancelAnimationFrame(frame)
    }
  }, [isImageModalOpen])

  useEffect(() => {
    // A selection from a different filter could delete hidden images.
    if (changingFilter && componentState.deleteMode) {
      setComponentState({ deleteMode: false, deleteSelection: [] })
    }
  }, [changingFilter, componentState.deleteMode, setComponentState])

  const handleDeleteImageClick = useCallback(async () => {
    await bulkDeleteImages(componentState.deleteSelection)
    setComponentState({ deleteMode: false, deleteSelection: [] })
    confirmationModal.remove()
  }, [componentState.deleteSelection, confirmationModal, setComponentState])

  const changeFilter = (filter: string) => {
    const query = new URLSearchParams(search)
    query.delete('model')
    query.delete('offset')
    if (filter === 'all') query.delete('filter')
    else query.set('filter', filter)
    navigate(query)
  }

  const changeSort = (sort: 'new' | 'old') => {
    libraryStorage.setItem('imagePageSort', sort)
    const query = new URLSearchParams(search)
    query.set('sort', sort)
    navigate(query)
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
      if (isLoading || isImageModalOpen || next < 0 || next >= totalImages)
        return
      const query = new URLSearchParams(search)
      query.set('offset', String(next))
      window.scrollTo(0, 0)
      navigate(query)
    },
    [LIMIT, totalImages, isLoading, isImageModalOpen, search, navigate]
  )

  const handleLoadMore = useCallback(
    (direction: 'prev' | 'next') => {
      const page = currentPage + (direction === 'prev' ? -1 : 1)
      if (isLoading || page < 1 || (page - 1) * LIMIT >= totalImages) return
      trackEvent({
        event: 'LOAD_MORE_IMAGES_CLICK',
        context: '/pages/images',
        data: { range: `${direction} - ${(page - 1) * LIMIT}` }
      })
      handlePageClick(page)
    },
    [LIMIT, currentPage, totalImages, isLoading, handlePageClick]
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

  const currentOffset = offset + 1
  const maxOffset = Math.min(offset + LIMIT, totalImages)

  const handleImageClick = useCallback(
    (e: React.MouseEvent<HTMLElement>, id: number, jobId: string) => {
      if (componentState.deleteMode) {
        const newArray: number[] = [...componentState.deleteSelection]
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

        showImageModal({ images, jobId })
      }
    },
    [
      componentState.deleteMode,
      componentState.deleteSelection,
      images,
      setComponentState,
      showImageModal
    ]
  )

  const handleDownloadClick = async () => {
    if (componentState.deleteSelection.length === 0) {
      return
    }

    setComponentState({ showDownloadModal: true })

    try {
      const { downloadImages } = await import('app/_utils/imageUtils')
      await downloadImages({
        imageArray: selectedGalleryImages(componentState.deleteSelection)
      })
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
    const delArray: number[] = [...componentState.deleteSelection]

    images.forEach((image) => {
      if (delArray.indexOf(image.id) === -1) {
        delArray.push(image.id)
      }
    })

    setComponentState({
      deleteSelection: delArray
    })
  }

  const handleFilterButtonClick = () => {
    if (componentState.showFilterMenu) {
      setComponentState({ showFilterMenu: false })
    } else {
      if (filterMode === 'all' && !isLoading && !loadFailed) {
        prepareGalleryFilters(totalImages)
      }
      setComponentState({
        showFilterMenu: true,
        showLayoutMenu: false
      })
    }
  }

  useEffect(() => {
    const handleKeyPress = (e: KeyboardEvent) => {
      if (isLoading) return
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
    isLoading,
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
      model: `"${model}" `,
      favorited: 'favorite ',
      unfavorited: 'unfavorited ',
      upscaled: 'upscaled ',
      text2img: 'text2img ',
      img2img: 'img2img ',
      inpainting: 'inpainted '
    }

    return descriptorMap[filterMode as keyof typeof descriptorMap]
  }

  const pagination = totalImages > LIMIT && (
    <Pagination
      currentPage={currentPage}
      totalCount={totalImages}
      pageSize={LIMIT}
      onPageChange={handlePageClick}
    />
  )

  return (
    <div className="relative" {...handlers}>
      {componentState.deleteMode && !isLoading && (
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
          <div inert={isLoading}>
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
          </div>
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
      {page && isLoading && (
        <span role="status" className="sr-only">
          Updating images…
        </span>
      )}
      <div aria-busy={isLoading} inert={isLoading}>
        <div className="flex flex-row justify-between w-full">
          {!componentState.deleteMode && totalImages > 0 && (
            <div className="mb-2 text-sm text-teal-500">
              Showing {currentOffset} - {maxOffset} of{' '}
              <strong>{totalImages}</strong> {countDescriptor()}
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
                    setComponentState({
                      deleteMode: false,
                      deleteSelection: []
                    })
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
        {loadFailed && (
          <div role="alert">
            Unable to load your images.{' '}
            <button onClick={refresh}>Try again</button>
          </div>
        )}
        {page && !loadFailed && images.length === 0 && filterMode !== 'all' && (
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
        {page && !loadFailed && images.length === 0 && filterMode === 'all' && (
          <div className="mt-2 mb-2">
            You haven&apos;t created any images yet.{' '}
            <Link href="/" className="text-cyan-400">
              Why not create something?
            </Link>
          </div>
        )}

        {!page && (
          <div style={{ height: '100vh' }}>
            <SpinnerV2 />
          </div>
        )}

        {pagination}
        {page && (
          <GalleryTiles
            images={images}
            grid={componentState.layoutMode === 'grid'}
            selecting={componentState.deleteMode}
            selection={componentState.deleteSelection}
            onImageClick={handleImageClick}
          />
        )}
        {pagination}
      </div>
    </div>
  )
}
