import React from 'react'
import styles from './text.module.css'

interface Props {
  children: React.ReactNode
}

const MobileHideText = (props: Props) => {
  return <span className={styles.HideOnMobile}>{props.children}</span>
}

export default MobileHideText
