import React from 'react'
import styles from '../DropDownMenu/dropDownMenu.module.css'

export interface IDropDownMenuItem {
  children: React.ReactNode
  onClick(): void
  handleClose?: () => void
}

const DropDownMenuItem = ({
  children,
  onClick = () => {},
  handleClose = () => {}
}: IDropDownMenuItem) => {
  const handleOnClick = () => {
    handleClose()
    onClick()
  }

  return (
    <li>
      <button className={styles.Item} onClick={handleOnClick} type="button">
        {children}
      </button>
    </li>
  )
}

export default DropDownMenuItem
