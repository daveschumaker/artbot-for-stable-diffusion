import { POLL_COMPLETED_JOBS_INTERVAL } from '_constants'
import { isAppActive } from 'app/_utils/appUtils'
import { onPrimaryTakeover } from 'app/_utils/primaryWindow'
import { subscribeQueueChanges } from './pendingJobsCache'

const SUBMIT_INTERVAL = 1100
const RECOVERY_INTERVAL = 10000
const REFRESH_RETRY = 5000

interface QueueTasks {
  work: () => { waiting: boolean; processing: boolean }
  submit: () => Promise<void>
  poll: () => Promise<void>
  recover: () => Promise<void>
  reconcile: () => Promise<void>
  onError: (error: unknown) => void
}

export function startPendingScheduler(tasks: QueueTasks, retryStartup = false) {
  let stopped = false
  let timer: ReturnType<typeof setTimeout>
  let running = false
  // Only elapsed time matters here. System clock corrections must not
  // postpone a poll or leave a submission stuck behind its cooldown.
  let nextRefresh = retryStartup ? 0 : Infinity
  let nextRecovery = retryStartup ? 0 : performance.now() + RECOVERY_INTERVAL
  let nextSubmit = 0
  let nextPoll = 0

  function wake() {
    if (stopped || running) return
    clearTimeout(timer)
    timer = setTimeout(tick, 0)
  }

  function refresh() {
    nextRefresh = 0
    wake()
  }

  async function maintain() {
    if (performance.now() >= nextRefresh) {
      nextRefresh = Infinity
      try {
        await tasks.reconcile()
      } catch (error) {
        nextRefresh = Math.min(nextRefresh, performance.now() + REFRESH_RETRY)
        tasks.onError(error)
      }
    }
    if (!stopped && performance.now() >= nextRecovery && isAppActive()) {
      await tasks.recover().catch(tasks.onError)
      nextRecovery = performance.now() + RECOVERY_INTERVAL
    }
  }

  async function tick() {
    running = true
    let delay = SUBMIT_INTERVAL
    try {
      if (isAppActive()) await maintain()
      if (stopped) return
      const { waiting, processing } = tasks.work()
      if (!isAppActive()) {
        if (!waiting && !processing && nextRefresh === Infinity)
          delay = RECOVERY_INTERVAL
        return
      }
      const now = performance.now()
      // A slow POST must leave other slots available on the next pass.
      if (waiting && now >= nextSubmit) {
        nextSubmit = now + SUBMIT_INTERVAL
        void tasks.submit().catch(tasks.onError)
      }
      // Polls space their starts. Wait for the pass to finish scheduling
      // checks before starting its cooldown, without blocking submissions.
      if (processing && now >= nextPoll) {
        nextPoll = Infinity
        void tasks
          .poll()
          .catch(tasks.onError)
          .finally(() => {
            nextPoll = performance.now() + POLL_COMPLETED_JOBS_INTERVAL
            wake()
          })
      }
      delay =
        Math.min(
          nextRefresh,
          nextRecovery,
          waiting ? nextSubmit : Infinity,
          processing ? nextPoll : Infinity
        ) - now
    } catch (error) {
      tasks.onError(error)
    } finally {
      running = false
      if (!stopped) timer = setTimeout(tick, Math.max(0, Math.ceil(delay)))
    }
  }

  const unsubscribe = subscribeQueueChanges(wake)
  const release = onPrimaryTakeover(refresh)
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', wake)
  wake()
  return () => {
    stopped = true
    clearTimeout(timer)
    unsubscribe()
    release()
    window.removeEventListener('focus', refresh)
    document.removeEventListener('visibilitychange', wake)
  }
}
