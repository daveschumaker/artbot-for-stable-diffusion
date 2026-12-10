import { CSSProperties } from 'react'
import styles from './spinner.module.css'

export default function SpinnerV2({
  style,
  size = 50
}: {
  size?: number
  style?: CSSProperties
}) {
  return (
    <svg
      className={styles.Spinner}
      viewBox="0 0 50 50"
      width={size}
      height={size}
      style={style}
    >
      <circle
        className={styles.Circle}
        cx="25"
        cy="25"
        r="20"
        fill="none"
        strokeWidth="5"
      />
    </svg>
  )
}
