import React from 'react'
import styles from './text.module.css'

interface TextProps {
  children?: React.ReactNode
}

const Text = (props: TextProps) => {
  return <div className={styles.Text}>{props.children}</div>
}

export default Text
