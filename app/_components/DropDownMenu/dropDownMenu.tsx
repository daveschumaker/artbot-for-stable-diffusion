import React, { ReactElement, useEffect, useRef } from 'react'
import styles from './dropDownMenu.module.css'
import { useOnClickOutside } from 'app/_hooks/useOnClickOutside'
import { IDropDownMenuItem } from '../DropDownMenuItem/dropDownMenuItem'

interface Props {
  children: any
  handleClose: () => void
  position?: string
}

const DropDownMenu = ({
  children,
  handleClose = () => {},
  position = ''
}: Props) => {
  const ref = useRef<HTMLDivElement>(null)
  useOnClickOutside(ref, () => {
    setTimeout(() => {
      handleClose()
    }, 200)
  })

  const keyDownHandler = (event: any) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      handleClose()
    }
  }

  useEffect(() => {
    document.addEventListener('keydown', keyDownHandler)

    return () => {
      document.removeEventListener('keydown', keyDownHandler)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <>
      <div
        className={
          position === 'left' ? `${styles.Menu} ${styles.Left}` : styles.Menu
        }
        ref={ref}
      >
        <ul>
          {React.Children.map(
            children,
            (child: ReactElement<IDropDownMenuItem>) => {
              if (
                React.isValidElement(child) &&
                typeof child.type !== 'string'
              ) {
                return React.cloneElement(child, { handleClose })
              }

              return child
            }
          )}
        </ul>
      </div>
    </>
  )
}

export default DropDownMenu

export const DropDownMenuSeparator = () => (
  <li className={styles.Separator} role="separator" />
)
