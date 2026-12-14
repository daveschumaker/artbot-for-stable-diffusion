import { IconChevronDown } from '@tabler/icons-react'
import { useState } from 'react'
import type { SelectPropsComponent } from '_types'
import styles from './OptionSelect.module.css'

type Option = { label: string; value: string }

export function OptionSelect({
  label,
  options,
  value,
  disabled,
  onChange
}: {
  label: string
  options: Option[]
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}) {
  return (
    <select
      aria-label={label}
      className={styles.field}
      disabled={disabled}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
    >
      {/* Model metadata can arrive after a saved sampler is restored. */}
      {!options.some((option) => option.value === value) && (
        <option disabled value={value}>
          {value}
        </option>
      )}
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  )
}

type Picker = typeof import('app/_components/Select/select').default

export function SearchableSelect({
  label,
  ...props
}: Omit<SelectPropsComponent, 'value'> & {
  label: string
  value: Option | Option[]
}) {
  const [Select, setSelect] = useState<Picker>()
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const selected = Array.isArray(props.value) ? props.value : [props.value]

  async function open(button: HTMLButtonElement) {
    button.focus()
    if (loading) return
    setLoading(true)
    setFailed(false)
    try {
      const picker = await import('app/_components/Select/select')
      // A slow download must not steal focus from a later edit.
      if (document.activeElement === button) setSelect(() => picker.default)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  if (Select) {
    return (
      <div className="w-full min-w-0">
        <Select {...props} aria-label={label} autoFocus defaultMenuIsOpen />
      </div>
    )
  }

  return (
    <button
      type="button"
      className={styles.field}
      aria-label={label}
      aria-haspopup="listbox"
      aria-expanded={false}
      aria-busy={loading}
      disabled={props.isDisabled}
      onClick={(event) => open(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          open(event.currentTarget)
        }
      }}
    >
      <span>
        {failed
          ? 'Could not load options. Try again'
          : selected.map((option) => option.label).join(', ') || 'Select...'}
      </span>
      <IconChevronDown size={18} />
    </button>
  )
}
