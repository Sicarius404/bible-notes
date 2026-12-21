import assert from 'node:assert/strict'
import test from 'node:test'
import type { BibleNote } from '@bible-notes/shared'
// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { libraryRecords, mergeLibraryDownload, updateLibraryNote } from './offline-bible-note-library.ts'

const note: BibleNote = {
  id: 'abc123def456ghi', user_id: 'user12345678901', title: 'Original',
  date: '2026-11-27 00:00:00.000Z', content: '<p>Original observations.</p>', verse_refs: ['John 1:1'],
  created_at: '2026-11-27 08:00:00.000Z', updated_at: '2026-11-27 08:00:00.000Z',
}

test('a delayed refresh preserves newly confirmed notes while applying server deletions', () => {
  const created = { ...note, id: 'newly-confirmed' }
  const changed = { ...note, title: 'Server edit', updated_at: '2026-11-27 09:00:00.000Z' }
  assert.deepEqual(mergeLibraryDownload([note], [note, created], []), [created])
  assert.deepEqual(mergeLibraryDownload([note], [changed], [note]), [changed])
  assert.deepEqual(mergeLibraryDownload([note], [changed], []), [changed])
})

test('a confirmation during the first download survives without marking a partial offline library ready', () => {
  const pending = updateLibraryNote(null, note.id, note)
  assert.deepEqual(pending, { partial: [note] })
  const complete = mergeLibraryDownload([], libraryRecords(pending), [])
  assert.deepEqual(complete, [note])
  assert.deepEqual(mergeLibraryDownload(complete, complete, []), [])
})
