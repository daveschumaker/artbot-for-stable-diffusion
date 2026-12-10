import { IconChevronLeft, IconChevronRight } from '@tabler/icons-react'
import styles from './imageNavButton.module.css'

interface IProps {
  action: string
  handleOnClick(): void
}

const ImageNavButton = ({ action, handleOnClick = () => {} }: IProps) => {
  const next = action === 'NEXT'

  return (
    <button
      aria-label={next ? 'Next image' : 'Previous image'}
      type="button"
      className={`${styles.NavButton} ${next ? styles.Next : styles.Prev}`}
      onClick={handleOnClick}
    >
      {next ? (
        <IconChevronRight aria-hidden="true" />
      ) : (
        <IconChevronLeft aria-hidden="true" />
      )}
    </button>
  )
}

export default ImageNavButton
