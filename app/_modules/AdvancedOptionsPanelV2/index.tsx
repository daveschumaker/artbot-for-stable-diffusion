import { memo } from 'react'
import ImageCount from '../AdvancedOptionsPanel/ImageCount'
import ModelOptions from './ModelOptions'
import styles from './advancedOptionsPanel.module.css'

function AdvancedOptionsPanelV2() {
  return (
    <div className={styles.AdvancedOptionsPanel}>
      <ImageCount />
      <ModelOptions />
    </div>
  )
}

export default memo(AdvancedOptionsPanelV2)
