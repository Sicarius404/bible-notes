import assert from 'node:assert/strict'
import test from 'node:test'
import type { BibleNote } from '@bible-notes/shared'
import type { BibleNoteEdit } from './offline-bible-note-storage'
// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { bibleCreationSaveNeedsReview, bibleCreationSaveState, bibleCreationWriteKey, confirmBibleNoteEdit, mergeCreateConflict, mergeQueuedSave, preserveBibleEditorDraft, recordBibleNoteCreateConflict, resolveBibleNoteConflict, resolveCompetingBibleNoteSave } from './bible-note-conflict.ts'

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

test('a draft flushed from the new-note conflict editor remains attached after keeping the server version', () => {
  const latestDraft = { ...queued.values, title: 'Typed during conflict review' }
  const transferred = { ...edit, draft: latestDraft, draftBase: server, draftSession: 'conflict-editor' }
  const result = resolveBibleNoteConflict(transferred, 'reviewed', { kind: 'keep-server' })

  assert.deepEqual(result?.draft, latestDraft)
  assert.deepEqual(result?.draftBase, server)
  assert.equal(result?.queued, undefined)
})

test('a create conflict transfers its latest queued submission and draft into the edit record', () => {
  const submitted = { ...edit, conflict: undefined, draft: undefined, queued: { ...queued, create: true } }
  const newerDraft = { ...draft, title: 'Typed while retry was in flight' }
  const conflicted = { ...submitted, draft: newerDraft }
  const serverNote = { ...server, id: 'server-note-id' }
  const result = recordBibleNoteCreateConflict({ [original.id]: conflicted }, original.id, queued.revision, serverNote)

  assert.equal(result[original.id]?.replacementId, serverNote.id)
  assert.deepEqual(result[serverNote.id]?.queued?.values, queued.values)
  assert.deepEqual(result[serverNote.id]?.draft, newerDraft)
  assert.deepEqual(result[serverNote.id]?.conflict?.server, serverNote)
  assert.equal(recordBibleNoteCreateConflict(result, original.id, queued.revision, serverNote), result)
})

test('a stale Save is retained behind the existing competing save without replacing the destination draft', () => {
  const destinationDraft = { ...queued.values, title: 'Destination draft C' }
  const firstCompeting = {
    id: original.id, revision: 'incoming-b', values: { ...queued.values, title: 'Incoming B' },
    session: 'tab-b', base: original,
  }
  const destination: BibleNoteEdit = {
    base: original,
    queued: { ...queued, values: { ...queued.values, title: 'Destination queued E' } },
    draft: destinationDraft,
    draftBase: original,
    draftSession: 'tab-c',
    needsAttention: true,
    competingSave: { token: 'review-b', submission: firstCompeting },
  }
  const staleValues = { ...queued.values, title: 'Stale Save F' }
  const stale = { id: original.id, revision: 'stale-f', values: staleValues, session: 'tab-a', base: original }
  const withStaleSave = mergeQueuedSave(destination, stale)
  assert.deepEqual(withStaleSave.draft, destinationDraft)
  assert.deepEqual(withStaleSave.draftBase, original)
  assert.deepEqual(withStaleSave.competingSave?.additional?.map(({ values }) => values.title), ['Stale Save F'])
  assert.equal(mergeQueuedSave(withStaleSave, { ...stale, revision: 'duplicate' }), withStaleSave)

  const keepExisting = resolveCompetingBibleNoteSave(withStaleSave, 'review-b', { kind: 'keep-existing' })
  assert.deepEqual(keepExisting?.queued?.values.title, 'Destination queued E')
  assert.equal(keepExisting?.competingSave?.submission.values.title, 'Stale Save F')
  assert.notEqual(keepExisting?.competingSave?.token, 'review-b')
  assert.deepEqual(keepExisting?.draft, destinationDraft)
  const keepIncoming = resolveCompetingBibleNoteSave(keepExisting, keepExisting?.competingSave?.token ?? '', {
    kind: 'keep-incoming', revision: 'accept-f',
  })
  assert.equal(keepIncoming?.queued?.revision, 'accept-f')
  assert.equal(keepIncoming?.queued?.values.title, 'Stale Save F')
  assert.deepEqual(keepIncoming?.draft, destinationDraft)
})

test('a submission arriving after acknowledgement queues behind a competing save without a queued primary', () => {
  const primary = {
    id: original.id, revision: 'primary', values: { ...queued.values, title: 'Primary submission' },
    session: 'tab-primary', base: original,
  }
  const acknowledged: BibleNoteEdit = {
    base: server,
    draft,
    draftBase: original,
    competingSave: { token: 'old-review', submission: primary },
    needsAttention: true,
  }
  const incoming = {
    id: original.id, revision: 'late-arrival', values: { ...queued.values, title: 'Late submission' },
    session: 'tab-late', base: server,
  }
  const merged = mergeQueuedSave(acknowledged, incoming)
  assert.equal(merged.queued, undefined)
  assert.deepEqual(merged.draft, draft)
  assert.deepEqual(merged.competingSave?.submission, primary)
  assert.equal(merged.competingSave?.token, 'old-review')
  assert.deepEqual(merged.competingSave?.additional?.[0], incoming)

  const choice = resolveCompetingBibleNoteSave(merged, 'old-review', { kind: 'keep-existing' })
  assert.equal(choice?.competingSave?.submission.revision, 'late-arrival')
  assert.ok(choice?.competingSave?.token)
  assert.notEqual(choice?.competingSave?.token, 'old-review')
  assert.deepEqual(choice?.draft, draft)

  const changed = mergeCreateConflict(acknowledged, { ...edit, next: incoming })
  assert.equal(changed.next, incoming)
  assert.notEqual(changed.competingSave?.token, 'old-review')
  assert.equal(resolveCompetingBibleNoteSave(changed, 'old-review', { kind: 'keep-existing' }), undefined)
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

test('confirming an interrupted edit advances the next queued save and preserves the local draft', () => {
  const next = { ...queued, revision: 'second', base: original, values: { ...queued.values, title: 'Second' } }
  const pending = { ...edit, conflict: undefined, needsAttention: false, next }
  const result = confirmBibleNoteEdit({ [original.id]: pending }, original.id, queued.revision, server)[original.id]
  assert.equal(result.queued?.revision, 'second')
  assert.equal(result.queued?.attempted, undefined)
  assert.equal(result.base, server)
  assert.equal(result.draft, draft)
})

test('replacement confirmation moves a second Save B to an empty destination and replays as a no-op', () => {
  const replacement: BibleNote = { ...original, ...queued.values, id: 'new123456789012', updated_at: '2026-11-27 10:00:00.000Z' }
  const saveB = { id: replacement.id, revision: 'save-b', session: 'tab-1', base: original, values: { ...queued.values, title: 'Save B' } }
  const pending = {
    [original.id]: {
      base: original,
      originalDeleted: true,
      queued: { ...queued, id: replacement.id, create: true },
      next: saveB,
    },
  }
  const confirmed = confirmBibleNoteEdit(pending, original.id, queued.revision, replacement)
  assert.equal(confirmed[original.id]?.replacementId, replacement.id)
  assert.equal(confirmed[original.id]?.queued, undefined)
  assert.equal(confirmed[original.id]?.next, undefined)
  assert.deepEqual(confirmed[replacement.id]?.base, replacement)
  assert.deepEqual(confirmed[replacement.id]?.queued, {
    id: replacement.id, revision: 'save-b', session: 'tab-1', values: saveB.values,
  })
  assert.equal(confirmBibleNoteEdit(confirmed, original.id, queued.revision, replacement), confirmed)
})

test('replacement confirmation moves B alongside a destination draft C keeping C original base', () => {
  const replacement: BibleNote = { ...original, ...queued.values, id: 'new123456789012', updated_at: '2026-11-27 10:00:00.000Z' }
  const destBase: BibleNote = { ...replacement, title: 'Older replacement view', updated_at: '2026-11-27 09:30:00.000Z' }
  const draftC = { ...queued.values, title: 'Draft C' }
  const draftD = { ...queued.values, title: 'Draft D' }
  const saveB = { id: replacement.id, revision: 'save-b', session: 'tab-1', base: original, values: { ...queued.values, title: 'Save B' } }
  const pending = {
    [original.id]: {
      base: original,
      originalDeleted: true,
      queued: { ...queued, id: replacement.id, create: true },
      next: saveB,
      draft: draftD,
      draftBase: original,
      draftSession: 'tab-1',
    },
    [replacement.id]: {
      base: destBase,
      draft: draftC,
      draftBase: destBase,
      draftSession: 'tab-2',
    },
  }
  const confirmed = confirmBibleNoteEdit(pending, original.id, queued.revision, replacement)
  assert.equal(confirmed[original.id]?.replacementId, replacement.id)
  assert.deepEqual(confirmed[original.id]?.draft, draftD)
  assert.deepEqual(confirmed[replacement.id]?.base, replacement)
  assert.deepEqual(confirmed[replacement.id]?.queued, {
    id: replacement.id, revision: 'save-b', session: 'tab-1', values: saveB.values,
  })
  assert.deepEqual(confirmed[replacement.id]?.draft, draftC)
  assert.deepEqual(confirmed[replacement.id]?.draftBase, destBase)
  assert.equal(confirmed[replacement.id]?.draftSession, 'tab-2')
  assert.equal(confirmBibleNoteEdit(confirmed, original.id, queued.revision, replacement), confirmed)
})

test('replacement confirmation preserves both B and destination queued save E until the user chooses', () => {
  const replacement: BibleNote = { ...original, ...queued.values, id: 'new123456789012', updated_at: '2026-11-27 10:00:00.000Z' }
  const draftC = { ...queued.values, title: 'Draft C' }
  const saveB = { id: replacement.id, revision: 'save-b', session: 'tab-1', base: original, values: { ...queued.values, title: 'Save B' } }
  const saveE = { id: replacement.id, revision: 'save-e', session: 'tab-2', values: { ...queued.values, title: 'Save E' } }
  const pending = {
    [original.id]: {
      base: original,
      originalDeleted: true,
      queued: { ...queued, id: replacement.id, create: true },
      next: saveB,
    },
    [replacement.id]: {
      base: replacement,
      queued: saveE,
      draft: draftC,
      draftBase: replacement,
      draftSession: 'tab-2',
    },
  }
  const confirmed = confirmBibleNoteEdit(pending, original.id, queued.revision, replacement)
  const dest = confirmed[replacement.id]
  assert.equal(confirmed[original.id]?.replacementId, replacement.id)
  assert.deepEqual(dest?.queued, saveE)
  assert.deepEqual(dest?.draft, draftC)
  assert.equal(dest?.needsAttention, true)
  assert.ok(dest?.competingSave?.token)
  assert.deepEqual(dest?.competingSave?.submission.values, saveB.values)
  assert.equal(confirmBibleNoteEdit(confirmed, original.id, queued.revision, replacement), confirmed)

  // Stale choice cannot overwrite a newer token.
  assert.equal(resolveCompetingBibleNoteSave(dest, 'stale-token', { kind: 'keep-incoming', revision: 'new-b' }), undefined)

  const token = dest?.competingSave?.token ?? ''
  const keptExisting = resolveCompetingBibleNoteSave(dest, token, { kind: 'keep-existing' })
  assert.deepEqual(keptExisting?.queued, saveE)
  assert.equal(keptExisting?.competingSave, undefined)
  assert.equal(keptExisting?.needsAttention, false)
  assert.deepEqual(keptExisting?.draft, draftC)

  const keptIncoming = resolveCompetingBibleNoteSave(dest, token, { kind: 'keep-incoming', revision: 'new-b' })
  assert.deepEqual(keptIncoming?.queued?.values, saveB.values)
  assert.equal(keptIncoming?.queued?.revision, 'new-b')
  assert.equal(keptIncoming?.queued?.attempted, false)
  assert.equal(keptIncoming?.competingSave, undefined)
  assert.equal(keptIncoming?.needsAttention, false)
  assert.deepEqual(keptIncoming?.draft, draftC)
})

test('an acknowledgement invalidates a competing choice made against an older revision', () => {
  const pending = { ...edit, conflict: undefined, competingSave: {
    token: 'before', submission: { ...queued, base: original, values: draft },
  } }
  const confirmed = confirmBibleNoteEdit({ [original.id]: pending }, original.id, queued.revision, server)
  const current = confirmed[original.id]
  assert.equal(resolveCompetingBibleNoteSave(current, 'before', { kind: 'keep-incoming', revision: 'stale' }), undefined)
  assert.deepEqual(current.competingSave?.submission.values, draft)
})

test('a changed create preserves the destination submission and draft before server review', () => {
  const existing = { base: original, queued, draft, draftBase: original }
  const values = { ...queued.values, title: 'Second Save' }
  const incoming = { ...edit, next: { ...queued, base: server, revision: 'second', values } }
  const merged = mergeCreateConflict(existing, incoming)
  assert.equal(merged.draftBase, original)
  assert.equal(merged.draft, draft)
  assert.equal(merged.queued, queued)
  assert.equal(merged.competingSave?.submission.values, values)
  assert.equal(resolveBibleNoteConflict(merged, 'reviewed', { kind: 'keep-server' }), undefined)
  const choice = resolveCompetingBibleNoteSave(merged, merged.competingSave!.token, { kind: 'keep-incoming', revision: 'chosen' })
  assert.equal(choice?.conflict?.server, server)
  assert.equal(choice?.queued?.values, values)
  assert.equal(choice?.needsAttention, true)
})


test('a different editor queued on the same original version is never automatically rebased', () => {
  const other = { id: original.id, revision: 'other', session: 'second-tab', base: original, values: draft }
  const result = confirmBibleNoteEdit({
    [original.id]: { base: original, queued, next: other },
  }, original.id, queued.revision, server)
  assert.deepEqual(result[original.id]?.base, original)
  assert.deepEqual(result[original.id]?.queued?.values, draft)
  assert.equal(result[original.id]?.queued?.session, 'second-tab')
})


test('saving in one editor keeps the other editor’s unsubmitted draft recoverable', () => {
  const baseline = { ...draft, title: original.title }
  const first = { ...draft, title: 'First editor draft' }
  const second = { ...draft, title: 'Second editor draft' }
  const fromA = preserveBibleEditorDraft({ base: original }, 'tab-a', original, baseline, first)
  const fromB = preserveBibleEditorDraft(fromA, 'tab-b', original, baseline, second)
  assert.deepEqual(fromB.draft, first)
  assert.deepEqual(fromB.otherDrafts?.['tab-b']?.values, second)
  const savedA = preserveBibleEditorDraft(fromB, 'tab-a', original, baseline)
  assert.equal(savedA.draft, undefined)
  assert.deepEqual(savedA.otherDrafts?.['tab-b']?.values, second)
  const updatedAfterReopen = preserveBibleEditorDraft(savedA, 'reopened-tab', original, second, {
    ...second, title: 'Reopened draft',
  })
  assert.equal(updatedAfterReopen.draft?.title, 'Reopened draft')
  assert.equal(updatedAfterReopen.otherDrafts, undefined)
})


test('an unverifiable missing original can keep the queued text on device without deleting another draft', () => {
  const missing: BibleNoteEdit = { ...edit, conflict: { token: 'missing', server: null, missing: true } }
  const local = resolveBibleNoteConflict(missing, 'missing', { kind: 'keep-deletion' })
  assert.equal(local?.originalMissing, true)
  assert.equal(local?.originalDeleted, false)
  assert.equal(local?.queued, undefined)
  assert.deepEqual(local?.draft, draft)
  assert.deepEqual(local?.otherDrafts?.['unavailable-submitted']?.values, queued.values)
  const replacement = resolveBibleNoteConflict(missing, 'missing', {
    kind: 'save-as-new', id: 'newnote20261221', revision: 'copy-of-unavailable',
  })
  assert.equal(replacement?.queued?.create, true)
  assert.deepEqual(replacement?.queued?.values, queued.values)
})


test('another editor changing a reopened create draft forces a separate local workspace', () => {
  const shared = { writer: 'editor-a', writerEpoch: 'revision-b', draft }
  assert.equal(bibleCreationWriteKey('create-slot', 'editor-b', 'revision-a', shared), 'editor-b')
  assert.equal(bibleCreationWriteKey('create-slot', 'editor-b', 'revision-b', shared), 'create-slot')
  assert.equal(bibleCreationWriteKey('create-slot', 'editor-a', 'revision-a', shared), 'create-slot')
  assert.equal(bibleCreationWriteKey('editor-b', 'editor-b', 'revision-a', shared), 'editor-b')
})


test('a stale explicit create save after acknowledgement must stay local even with unchanged writer epoch', () => {
  const pending = { writer: 'editor-a', writerEpoch: 'epoch', queued }
  const reviewed = bibleCreationSaveState(pending)
  assert.equal(bibleCreationSaveNeedsReview(reviewed, { ...pending, queued: { ...queued, attempted: false } }), false)
  assert.equal(bibleCreationSaveNeedsReview(reviewed, {
    writer: pending.writer, writerEpoch: pending.writerEpoch, syncedId: original.id,
  }), true)
  assert.equal(bibleCreationSaveNeedsReview(reviewed, {
    writer: pending.writer, writerEpoch: pending.writerEpoch, conflictId: original.id,
  }), true)
})
