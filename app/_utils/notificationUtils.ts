import { makeStore } from 'statery'

type Message = { message: string }

export const toastStore = makeStore<{
  Container: typeof import('react-toastify').ToastContainer | null
  fallback: string
}>({ Container: null, fallback: '' })

function notify(kind: 'success' | 'error', { message }: Message) {
  if (!message) return

  // Toastify queues messages until its container mounts. Retain the loaded
  // component so even a notification fired during startup can activate it.
  void import('react-toastify')
    .then(({ toast, ToastContainer }) => {
      toastStore.set(() => ({ Container: ToastContainer, fallback: '' }))
      toast[kind](message, {
        pauseOnFocusLoss: false,
        position: 'top-center',
        autoClose: 2500,
        hideProgressBar: false,
        closeOnClick: true,
        pauseOnHover: false,
        draggable: false,
        theme: 'light'
      })
    })
    .catch(() => {
      // A chunk failure may itself be the error the user needs to see.
      toastStore.set(() => ({ fallback: message }))
    })
}

export const showSuccessToast = (message: Message) => notify('success', message)
export const showErrorToast = (message: Message) => notify('error', message)
