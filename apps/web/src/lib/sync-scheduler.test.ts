import assert from 'node:assert/strict'
import test from 'node:test'
// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { scheduleSync } from './sync-scheduler.ts'

test('a changed revision wakes once after an active pass, and cleanup cancels retries', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const events = new EventTarget()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const runs: string[] = []
  const stop = scheduleSync(events, 'alice:edits', 3000, async () => {
    runs.push('first')
    await gate
  })
  events.dispatchEvent(new Event('focus'))
  t.mock.timers.tick(3000)
  stop()
  const finish = scheduleSync(events, 'alice:edits', 3000, async () => {
    runs.push('second')
    throw new Error('offline')
  })
  const other = scheduleSync(events, 'bob:edits', 3000, async () => { runs.push('other') })
  other()
  assert.deepEqual(runs, ['first', 'other'])
  release()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(runs, ['first', 'other', 'second'])
  t.mock.timers.tick(3000)
  finish()
  t.mock.timers.tick(3000)
  events.dispatchEvent(new Event('focus'))
  assert.deepEqual(runs, ['first', 'other', 'second', 'second'])
})
