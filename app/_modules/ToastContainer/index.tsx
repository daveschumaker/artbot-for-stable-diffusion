'use client'

import { useStore } from 'statery'
import { toastStore } from 'app/_utils/notificationUtils'
import 'react-toastify/dist/ReactToastify.css'

export default function ToastContainer() {
  const { Container, fallback } = useStore(toastStore)
  if (fallback) {
    return (
      <div
        role="alert"
        className="fixed top-4 inset-x-4 z-50 mx-auto w-fit rounded bg-white p-4 text-black shadow"
      >
        {fallback}
        <button
          className="ml-3 underline"
          onClick={() => toastStore.set(() => ({ fallback: '' }))}
        >
          Dismiss
        </button>
      </div>
    )
  }
  return Container ? <Container /> : null
}
