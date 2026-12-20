import assert from 'node:assert/strict'
import test from 'node:test'
import { ClientResponseError } from 'pocketbase'
// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { syncBibleNoteCreate, type BibleNoteSubmission } from './offline-bible-note-sync.ts'

const submission: BibleNoteSubmission = {
  id: 'abc123def456ghi',
  revision: 'version-a',
  values: {
    title: 'Peter steps out of the boat',
    date: '2026-11-26',
    verse_refs: ['Matthew 14:29'],
    content: '<p>Peter walks toward Jesus.</p>',
    verseInput: '',
  },
}

type Transport = Parameters<typeof syncBibleNoteCreate>[1]
type Note = Awaited<ReturnType<Transport['get']>>

test('retrying a create whose response was lost confirms the original note', async () => {
  const notes = new Map<string, Note>()
  const server: Transport = {
    async create(note) {
      if (notes.has(note.id)) {
        throw new ClientResponseError({
          status: 400,
          response: { data: { id: { code: 'validation_not_unique' } } },
        })
      }
      notes.set(note.id, { ...note, date: '2026-11-26 00:00:00.000Z' })
      throw new ClientResponseError({ status: 0 })
    },
    async get(id) {
      const note = notes.get(id)
      if (!note) throw new ClientResponseError({ status: 404 })
      return note
    },
  }

  assert.equal(await syncBibleNoteCreate(submission, server), 'waiting')
  assert.equal(await syncBibleNoteCreate(submission, server), 'synced')
  assert.equal(notes.size, 1)
  assert.equal(notes.get(submission.id)?.content, '<p>Peter walks toward Jesus.</p>')
})

test('leaves a save pending for attention when PocketBase returns different note values', async () => {
  const server: Transport = {
    async create(note) {
      return { ...note, title: '' }
    },
    async get() {
      throw new ClientResponseError({ status: 404 })
    },
  }

  assert.equal(await syncBibleNoteCreate(submission, server), 'needsAttention')
})
