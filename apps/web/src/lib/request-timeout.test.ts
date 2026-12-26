import assert from 'node:assert/strict'
import test from 'node:test'
// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { withRequestTimeout } from './request-timeout.ts'

test('detail requests stop on timeout or query cancellation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const query = new AbortController()
  const wait = (signal: AbortSignal) => new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => resolve(), { once: true })
  })
  const first = withRequestTimeout(query.signal, 8000, wait)
  t.mock.timers.tick(8000)
  await first
  assert.equal(query.signal.aborted, false)
  const second = withRequestTimeout(query.signal, 8000, wait)
  query.abort()
  await second
})

test('background requests time out without a parent signal and release timers after success', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const completed = await withRequestTimeout(undefined, 10_000, async signal => signal)
  const stalled = withRequestTimeout(undefined, 10_000, signal => new Promise<void>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const rejected = assert.rejects(stalled, { name: 'AbortError' })
  t.mock.timers.tick(10_000)
  await rejected
  assert.equal(completed.aborted, false)
})
