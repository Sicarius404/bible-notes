import assert from 'node:assert/strict'
import test from 'node:test'
// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { acknowledgeCollectionSave, collectionRecoveryLinks, type OfflineCollection } from './offline-collections.ts'

const id = 'abc123def456ghi'
const values = { content: 'Submitted', date: '2026-11-27' }
const base = { ...values, id, user_id: 'owner', created_at: 'initial', updated_at: 'initial' }
const queued = { id, revision: 'first', base, values }
const draft = { base, values: { ...values, content: 'Still typing' } }
const state: OfflineCollection = { records: {}, library: [], work: { [id]: { queued, draft } } }

test('a refresh dropping a note keeps local drafts and deletion conflicts reachable', () => {
  for (const work of [{ draft }, { draft, deleted: true }, { queued, draft, conflict: { server: null } }]) {
    assert.deepEqual(collectionRecoveryLinks({ ...state, work: { [id]: work } }, []), [{ id, values: draft.values }])
  }
})

test('recovery links skip visible notes, pending copies, completed saves and the creation form', () => {
  const copy = { ...queued, id: 'replacement' }
  const work = { [id]: { queued: copy }, new: { draft }, done: { saved: base } }
  assert.deepEqual(collectionRecoveryLinks(state, [base]), [])
  assert.deepEqual(collectionRecoveryLinks({ ...state, work }, [copy]), [])
  assert.deepEqual(collectionRecoveryLinks({ ...state, work }, []), [{ id, values }])
})

test('an acknowledgement advances only the next explicit save and leaves later typing local', () => {
  const next = { ...queued, revision: 'second', values: { ...values, content: 'Second' } }
  const pending = { ...state, work: { [id]: { queued, next, draft } } }
  const saved = { ...base, updated_at: 'second' }
  const result = acknowledgeCollectionSave(pending, id, queued.revision, saved)
  assert.deepEqual(result.work[id].queued, { ...next, base: saved })
  assert.deepEqual(result.work[id].draft, { ...draft, base: saved })
  assert.equal(acknowledgeCollectionSave(result, id, queued.revision, saved), result)
  assert.deepEqual(result.library, [saved])
})
