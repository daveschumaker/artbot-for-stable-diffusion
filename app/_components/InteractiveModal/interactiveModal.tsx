import React, { useEffect, useState } from 'react'
import type { CSSProperties } from 'react'

import Overlay from 'app/_components/Overlay'
import { useSwipeable } from 'react-swipeable'
import clsx from 'clsx'
import useLockedBody from 'app/_hooks/useLockedBody'
import styles from './modal.module.css'
import { IconX } from '@tabler/icons-react'

interface Props {
  children: React.ReactNode
  className?: string
  disableSwipe?: boolean
  handleClose: () => any
  leftButton?: boolean
  maxHeight?: string
  maxWidth?: string
  setDynamicHeight?: number
  title?: string
}

const InteractiveModal = (props: Props) => {
  const [, setLocked] = useLockedBody(false)

  const {
    className = '',
    disableSwipe = false,
    handleClose = () => {},
    setDynamicHeight = 512,
    title = '',
    leftButton,
    maxHeight = '100%'
  } = props
  const [startAnimation, setStartAnimation] = useState(false)
  const [height, setHeight] = useState(512)

  const handlers = useSwipeable({
    onSwipedDown: () => {
      onClose()
    },
    preventScrollOnSwipe: true,
    swipeDuration: 250,
    trackTouch: true,
    delta: 35
  })

  const keyDownHandler = (event: any) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      props?.handleClose()
    }
  }

  const onClose = () => {
    setStartAnimation(false)
    setTimeout(() => {
      handleClose()
    }, 150)
  }

  useEffect(() => {
    setLocked(true)

    document.addEventListener('keydown', keyDownHandler)

    return () => {
      document.removeEventListener('keydown', keyDownHandler)
      setLocked(false)
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!isNaN(setDynamicHeight) && setDynamicHeight !== null) {
      setHeight(setDynamicHeight + 56)
    }
  }, [setDynamicHeight])

  useEffect(() => {
    setStartAnimation(true)
  }, [])

  return (
    <>
      <Overlay handleClose={onClose} />
      <div
        aria-label={title || 'Dialog'}
        aria-modal="true"
        role="dialog"
        className={clsx(styles.Modal, startAnimation && styles.Open, className)}
        style={
          {
            maxHeight,
            '--modal-height': height ? `${height}px` : undefined,
            '--modal-max-width': props.maxWidth
          } as CSSProperties
        }
      >
        {title && <div className={styles.ModalTitle}>{title}</div>}
        <div className={styles.Content}>{props.children}</div>
        {!disableSwipe && <div className={styles.SwipeCapture} {...handlers} />}
        <button
          aria-label="Close"
          className={styles.Close}
          onClick={onClose}
          type="button"
        >
          <IconX size={28} aria-hidden="true" />
        </button>
        {leftButton && <div className={styles.LeftButton}>{leftButton}</div>}
      </div>
    </>
  )
}

export default InteractiveModal
