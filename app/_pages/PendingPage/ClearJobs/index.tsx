import { IconClearAll } from '@tabler/icons-react'
import { Button } from 'app/_components/Button'
import { useState } from 'react'
import { clearPendingJobs } from 'app/_controllers/clearPendingJobs'
import { showErrorToast } from 'app/_utils/notificationUtils'
import DropdownOptions from 'app/_modules/DropdownOptions'

const options = [
  { scope: 'done', label: 'Done' },
  { scope: 'pending', label: 'Pending' },
  { scope: 'error', label: 'Error' }
] as const

export default function ClearJobs({
  filter,
  size
}: {
  filter: string
  size?: string
}) {
  const [showDropdown, setShowDropdown] = useState(false)

  const handleClear = async (scope: (typeof options)[number]['scope']) => {
    setShowDropdown(false)
    try {
      await clearPendingJobs(scope)
    } catch {
      showErrorToast({
        message: 'Unable to clear all selected jobs. Please try again.'
      })
    }
  }

  return (
    <>
      {showDropdown && (
        <DropdownOptions
          handleClose={() => setShowDropdown(false)}
          title="Clear Jobs"
          top="46px"
          maxWidth="280px"
        >
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              rowGap: '16px',
              padding: '16px 0 4px 0'
            }}
          >
            {options.map(({ scope, label }) => (
              <button
                key={scope}
                type="button"
                className="text-left"
                onClick={() => handleClear(scope)}
              >
                {label}
              </button>
            ))}
          </div>
        </DropdownOptions>
      )}
      <Button
        disabled={filter === 'processing'}
        onClick={() => setShowDropdown(true)}
        size={size}
      >
        <IconClearAll stroke={1.5} /> Clear jobs
      </Button>
    </>
  )
}
