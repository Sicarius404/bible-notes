type Pass = () => Promise<void>
type Running = { again?: Pass }

// Effects restart when the pending revisions change. Keep the lock alive
// through cleanup until the previous request has actually settled.
const active = new Map<string, Running>()

export function scheduleSync(events: EventTarget, key: string, interval: number, run: Pass) {
  let stopped = false
  const wake = async () => {
    if (stopped) return
    const current = active.get(key)
    if (current) {
      current.again = wake
      return
    }
    const running: Running = {}
    active.set(key, running)
    try {
      await run()
    } catch {
      // Storage or transport failed. The durable queue survives for retry.
    } finally {
      active.delete(key)
      void running.again?.()
    }
  }
  void wake()
  events.addEventListener('focus', wake)
  const timer = setInterval(wake, interval)
  return () => {
    stopped = true
    events.removeEventListener('focus', wake)
    clearInterval(timer)
  }
}
