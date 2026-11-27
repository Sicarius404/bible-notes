import assert from 'node:assert/strict'
import test from 'node:test'
import type { BibleNote } from '@bible-notes/shared'
import type { BibleNoteEdit } from './offline-bible-note-storage'
// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { confirmBibleNoteEdit, resolveBibleNoteConflict } from './bible-note-conflict.ts'

const original: BibleNote = {
  id: 'abc123def456ghi',
  user_id: 'user12345678901',
  title: 'Original',
  date: '2026-11-27 00:00:00.000Z',
  content: '<p>Original observations.</p>',
  verse_refs: ['John 1:1'],
  created_at: '2026-11-27 08:00:00.000Z',
  updated_at: '2026-11-27 08:00:00.000Z',
}
const server = { ...original, title: 'Server edit', updated_at: '2026-11-27 09:00:00.000Z' }
const queued = {
  id: original.id,
  revision: 'submitted',
  session: 'editor',
  attempted: true,
  values: {
    title: 'Queued edit',
    content: '<p>Submitted observations.</p>',
    date: '2026-11-27',
    verse_refs: ['John 1:1'],
    verseInput: '',
  },
}
const draft = { ...queued.values, title: 'Local draft' }
const edit: BibleNoteEdit = {
  base: original,
  queued,
  draft,
  draftBase: original,
  draftSession: 'editor',
  needsAttention: true,
  conflict: { token: 'reviewed', server },
}

test('keeping the local version queues the submitted values against the reviewed server version', () => {
  const result = resolveBibleNoteConflict(edit, 'reviewed', { kind: 'keep-local', revision: 'explicit-retry' })

  assert.deepEqual(result?.base, server)
  assert.deepEqual(result?.queued?.values, queued.values)
  assert.equal(result?.queued?.revision, 'explicit-retry')
  assert.equal(result?.queued?.attempted, false)
  assert.equal(result?.conflict, undefined)
  assert.deepEqual(result?.draft, draft)
})

test('a decision for an earlier conflict cannot replace a newer server version', () => {
  const updated = {
    ...edit,
    conflict: { token: 'current', server: { ...server, title: 'Changed again' } },
  }
  assert.equal(resolveBibleNoteConflict(updated, 'reviewed', { kind: 'keep-local', revision: 'stale' }), undefined)
  assert.equal(resolveBibleNoteConflict(updated, 'reviewed', { kind: 'keep-server' }), undefined)
})

test('keeping the server version clears the queued save and keeps the newer local draft', () => {
  const result = resolveBibleNoteConflict(edit, 'reviewed', { kind: 'keep-server' })

  assert.deepEqual(result?.base, server)
  assert.equal(result?.queued, undefined)
  assert.equal(result?.conflict, undefined)
  assert.deepEqual(result?.draft, draft)
  assert.deepEqual(result?.draftBase, original)
})

test('keeping the server version clears a duplicate autosave of the submitted values', () => {
  const result = resolveBibleNoteConflict({ ...edit, draft: queued.values }, 'reviewed', { kind: 'keep-server' })

  assert.equal(result?.draft, undefined)
})

const deleted: BibleNoteEdit = { ...edit, conflict: { token: 'deleted', server: null } }

test('keeping deletion removes the queued save and keeps the draft recoverable from the old note', () => {
  const result = resolveBibleNoteConflict(deleted, 'deleted', { kind: 'keep-deletion' })

  assert.equal(result?.originalDeleted, true)
  assert.equal(result?.queued, undefined)
  assert.equal(result?.conflict, undefined)
  assert.deepEqual(result?.draft, draft)
  assert.ok(result)
  const kept = { [original.id]: result }
  assert.equal(confirmBibleNoteEdit(kept, original.id, queued.revision, original), kept)
})

test('saving a deleted note as new creates only the queued version and moves the draft after confirmation', () => {
  const replacement = { ...original, ...queued.values, id: 'new123456789012' }
  const result = resolveBibleNoteConflict(deleted, 'deleted', {
    kind: 'save-as-new', id: replacement.id, revision: 'replacement-save',
  })
  assert.ok(result)
  assert.equal(result.queued?.id, replacement.id)
  assert.equal(result.queued?.create, true)
  assert.deepEqual(result.queued?.values, queued.values)

  const pending = { [original.id]: result }
  const confirmed = confirmBibleNoteEdit(pending, original.id, 'replacement-save', replacement)
  assert.equal(confirmed[original.id]?.replacementId, replacement.id)
  assert.equal(confirmed[original.id]?.draft, undefined)
  assert.equal(confirmed[replacement.id]?.queued, undefined)
  assert.deepEqual(confirmed[replacement.id]?.draft, draft)
  assert.deepEqual(confirmed[replacement.id]?.draftBase, replacement)
})

test('a recovered draft without a recorded base keeps the earlier revision when an edit is acknowledged', () => {
  const pending = { [original.id]: { ...edit, conflict: undefined, draftBase: undefined } }
  const confirmed = confirmBibleNoteEdit(pending, original.id, queued.revision, server)

  assert.deepEqual(confirmed[original.id]?.base, server)
  assert.deepEqual(confirmed[original.id]?.draft, draft)
  assert.deepEqual(confirmed[original.id]?.draftBase, original)
})
