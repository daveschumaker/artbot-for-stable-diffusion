'use client'

import {
  IconAlertTriangle,
  IconCalculator,
  IconSquarePlus,
  IconTrash
} from '@tabler/icons-react'

import { Button } from 'app/_components/Button'
import Linker from 'app/_components/Linker'
import Errors from 'app/_utils/errors'
import { forwardRef, useState } from 'react'
import DropdownOptions from 'app/_modules/DropdownOptions'
import dynamic from 'next/dynamic'
import useLockedBody from 'app/_hooks/useLockedBody'
import styles from './actionPanel.module.css'
import { useInput } from 'app/_modules/InputProvider/context'
import clsx from 'clsx'
import { useInputErrors } from 'app/_modules/ErrorProvider/context'
import { useModal } from '@ebay/nice-modal-react'
import Modal from 'app/_componentsV2/Modal'

const DryRunCalculator = dynamic(
  () => import('../PromptInput/DryRunCalculator'),
  {
    loading: () => <div role="status">Loading estimate…</div>
  }
)
const ErrorsPanel = dynamic(() => import('./ErrorsPanel'))
const DeleteConfirmModal = dynamic(
  () => import('app/_modules/DeleteConfirmModal')
)

interface Props {
  errors: { [key: string]: boolean }
  disableSubmit?: boolean
  resetInput: () => void
  handleSubmit: () => void
  isFixed?: boolean
  pending: boolean
  totalImagesRequested: number
  loggedIn: boolean | null
  totalKudosCost: number
  kudosPerImage: string
  batchDescription?: string
  planError?: string
  showStylesDropdown?: boolean
}

const ActionPanel = forwardRef<HTMLDivElement, Props>(
  (
    {
      batchDescription,
      planError,
      disableSubmit = false,
      errors,
      resetInput,
      handleSubmit,
      isFixed,
      pending,
      totalImagesRequested,
      loggedIn = false,
      totalKudosCost,
      kudosPerImage
    }: Props,
    ref
  ) => {
    const { input } = useInput()
    const { blockJobs, inputErrors } = useInputErrors()
    const errorsModal = useModal(Modal)

    const [, setLocked] = useLockedBody(false)
    const [showResetConfirmModal, setShowResetConfirmModal] = useState(false)
    const [quoteInput, setQuoteInput] = useState<typeof input | null>(null)

    function areThereCriticalErrors() {
      return (
        Object.keys(errors || {}).filter(
          (key: string) => errors[key] && Errors[key]?.blocksCreation
        ).length > 0
      )
    }

    let showWarningButton = inputErrors && !blockJobs
    let showErrorsButton = inputErrors && blockJobs

    return (
      <>
        {showResetConfirmModal && (
          <DeleteConfirmModal
            deleteButtonText="Reset"
            onConfirmClick={() => {
              setLocked(false)
              resetInput()
              setShowResetConfirmModal(false)
            }}
            closeModal={() => {
              setLocked(false)
              setShowResetConfirmModal(false)
            }}
          >
            <h3
              className="text-lg font-medium leading-6 text-gray-900"
              id="modal-title"
            >
              Reset all settings?
            </h3>
            <div className="mt-2">
              <p className="text-sm text-gray-500">
                Are you sure you want to reset all image generation parameters
                to default settings?
              </p>
            </div>
          </DeleteConfirmModal>
        )}

        <div
          className={clsx(
            styles.CreateImageActionPanel,
            isFixed && styles.FixedPanel
          )}
          ref={ref}
        >
          <div className={clsx('flex flex-col justify-start w-full gap-2')}>
            <div
              className="flex flex-row gap-2 sm:mt-0"
              style={{
                justifyContent: 'flex-end'
              }}
            >
              <div
                style={{
                  columnGap: '4px',
                  display: 'flex',
                  position: 'relative'
                }}
              >
                <Button
                  title="Clear current input"
                  size="small"
                  theme="secondary"
                  onClick={() => {
                    setShowResetConfirmModal(true)
                  }}
                  style={{ paddingRight: '6px' }}
                >
                  <span>
                    <IconTrash stroke={1.5} />
                  </span>
                  <span className="hidden md:flex">Reset</span>
                </Button>
                <Button
                  title="Create new image"
                  onClick={handleSubmit}
                  disabled={
                    disableSubmit ||
                    Boolean(planError) ||
                    pending ||
                    areThereCriticalErrors() ||
                    blockJobs
                  }
                  size="small"
                  width="100px"
                >
                  <span>{pending ? '' : <IconSquarePlus stroke={1.5} />}</span>
                  {pending ? 'Creating...' : 'Create'}
                </Button>
                {showWarningButton && (
                  <Button
                    className={styles['error-btn']}
                    onClick={() => {
                      errorsModal.show({
                        content: <ErrorsPanel inputErrors={inputErrors} />,
                        title: 'Validation Errors',
                        maxWidth: 'max-w-[640px]'
                      })
                    }}
                  >
                    <div style={{ color: 'orange' }}>
                      <IconAlertTriangle stroke={1.5} />
                    </div>
                    Warnings
                  </Button>
                )}
                {showErrorsButton && (
                  <Button
                    className={styles['error-btn']}
                    onClick={() => {
                      errorsModal.show({
                        content: <ErrorsPanel inputErrors={inputErrors} />,
                        title: 'Validation Errors',
                        maxWidth: 'max-w-[640px]'
                      })
                    }}
                  >
                    <div style={{ color: 'red' }}>
                      <IconAlertTriangle stroke={1.5} />
                    </div>
                    Errors
                  </Button>
                )}
                {loggedIn && (
                  <Button
                    disabled={!input.prompt || Boolean(planError)}
                    title="Estimate with AI Horde"
                    onClick={() => setQuoteInput(input)}
                    size="square-small"
                  >
                    <IconCalculator stroke={1.5} />
                  </Button>
                )}

                {quoteInput === input && !planError && (
                  <DropdownOptions
                    handleClose={() => setQuoteInput(null)}
                    title="Dry-run (kudos estimate)"
                    top="46px"
                  >
                    <DryRunCalculator input={input} />
                  </DropdownOptions>
                )}
              </div>
            </div>
            <div
              className="flex flex-row"
              style={{
                fontSize: '12px',
                justifyContent: 'flex-end'
              }}
            >
              <div className="flex flex-col justify-end">
                <div
                  className="flex flex-row gap-2 text-xs"
                  style={{
                    justifyContent: 'flex-end'
                  }}
                >
                  {planError ? (
                    <span
                      role="alert"
                      className="max-w-xs text-right text-error"
                    >
                      {planError}
                    </span>
                  ) : batchDescription ? (
                    <span className="max-w-xs text-right">
                      {batchDescription}
                    </span>
                  ) : (
                    <>
                      Images to request: <strong>{totalImagesRequested}</strong>
                    </>
                  )}
                </div>
                {loggedIn && !planError && (
                  <>
                    <div
                      className="flex flex-row gap-2 text-xs"
                      style={{
                        justifyContent: 'flex-end'
                      }}
                    >
                      {' '}
                      Estimated total{' '}
                      <Linker href="/faq#kudos" passHref>
                        <>{totalKudosCost} kudos</>
                      </Linker>
                    </div>
                    <div
                      className="flex flex-row gap-2 text-xs"
                      style={{
                        justifyContent: 'flex-end'
                      }}
                    >
                      Average per image
                      <Linker href="/faq#kudos" passHref>
                        <>{kudosPerImage} kudos</>
                      </Linker>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </>
    )
  }
)

ActionPanel.displayName = 'ActionPanel'
export default ActionPanel
