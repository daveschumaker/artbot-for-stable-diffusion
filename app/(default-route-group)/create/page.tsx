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
      {/* A plain visit can accept text as soon as the HTML arrives. Leave
          recovery and links that load specific inputs under React's control.
          Record an edit even if the user types and then clears the field. */}
      <script
        dangerouslySetInnerHTML={{
          __html: `
            (() => {
              const field = document.getElementById('create-prompt')
              if (!field || !field.disabled) return
              const params = new URLSearchParams(location.search)
              if (['drawing', 'edit', 'model', 'preset', 'prompt'].some(key => params.has(key))) return
              try {
                if (localStorage.getItem('ArtBotLibrarySelection:transition')) return
              } catch { return }
              field.addEventListener('input', () => {
                if (field.hasAttribute('data-restoring')) field.artbotEdited = true
              }, { once: true })
              field.disabled = false
            })()
          `
        }}
      />
    </div>
  )
}
