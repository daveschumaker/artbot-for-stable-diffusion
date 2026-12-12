import PendingPanel from 'app/_modules/PendingPanel'
import CreatePage from 'app/_pages/CreatePage'
import styles from './page.module.css'
import { InputProvider } from 'app/_modules/InputProvider/context'
import { InputErrorsProvider } from 'app/_modules/ErrorProvider/context'

export default function Page() {
  return (
    <div className={styles.CreatePageLayout}>
      <InputProvider>
        <InputErrorsProvider>
          <CreatePage className={styles.CreatePanel} />
        </InputErrorsProvider>
        <PendingPanel />
      </InputProvider>
    </div>
  )
}
