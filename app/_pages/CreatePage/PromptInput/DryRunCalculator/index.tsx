import type DefaultPromptInput from 'app/_data-models/DefaultPromptInput'
import { quoteSubmission } from 'app/_api/quoteSubmission'
import SpinnerV2 from 'app/_components/Spinner'
import { useEffect, useState } from 'react'

export default function DryRunCalculator({
  input
}: {
  input: DefaultPromptInput
}) {
  const [quote, setQuote] =
    useState<Awaited<ReturnType<typeof quoteSubmission>>>()
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30000)
    let active = true
    quoteSubmission(input, controller.signal)
      .then((result) => {
        if (active) setQuote(result)
      })
      .catch(() => {
        if (active)
          setQuote({
            error: 'Horde estimate unavailable. Close and try again.'
          })
      })
      .finally(() => clearTimeout(timer))
    return () => {
      active = false
      clearTimeout(timer)
      controller.abort()
    }
  }, [input])

  if (!quote) return <SpinnerV2 size={24} />
  if (quote.total === undefined) return <p role="status">{quote.error}</p>
  return (
    <div style={{ fontSize: '12px', padding: '4px 0' }}>
      <div>
        Estimated total for {quote.images} images{' '}
        <strong>{Number(quote.total.toFixed(2))} kudos</strong>
      </div>
      <div>
        Average per image{' '}
        <strong>{(quote.total / quote.images).toFixed(2)} kudos</strong>
      </div>
      <div>AI Horde dry run. Random settings may vary.</div>
    </div>
  )
}
