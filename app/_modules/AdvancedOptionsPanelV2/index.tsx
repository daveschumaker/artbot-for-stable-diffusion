import dynamic from 'next/dynamic'
import { memo } from 'react'
import ImageCount from '../AdvancedOptionsPanel/ImageCount'
import styles from './advancedOptionsPanel.module.css'

const ModelOptions = dynamic(() => import('./ModelOptions'), {
  loading: () => null
})

function AdvancedOptionsPanelV2({ showOptions }: { showOptions: boolean }) {
  return (
    <div className={styles.AdvancedOptionsPanel}>
      <ImageCount />
      {showOptions && <ModelOptions />}
    </div>
  )
}

export default memo(AdvancedOptionsPanelV2)
