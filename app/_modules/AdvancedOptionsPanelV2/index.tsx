import dynamic from 'next/dynamic'
import ImageCount from '../AdvancedOptionsPanel/ImageCount'
import styles from './advancedOptionsPanel.module.css'

const ModelOptions = dynamic(() => import('./ModelOptions'))

export default function AdvancedOptionsPanelV2({
  showOptions
}: {
  showOptions: boolean
}) {
  return (
    <div className={styles.AdvancedOptionsPanel}>
      <ImageCount />
      {showOptions && <ModelOptions />}
    </div>
  )
}
