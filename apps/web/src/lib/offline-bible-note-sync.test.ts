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

  assert.deepEqual(await syncBibleNoteCreate(submission, server), { status: 'waiting' })
  const confirmed = await syncBibleNoteCreate(submission, server)
  assert.equal(confirmed.status, 'synced')
  if (confirmed.status === 'synced') {
    assert.equal(confirmed.note.content, '<p>Peter walks toward Jesus.</p>')
  }
  assert.equal(notes.size, 1)
  assert.equal(notes.get(submission.id)?.content, '<p>Peter walks toward Jesus.</p>')
})

test('returns the fetched server record when PocketBase has different note values', async () => {
  const changed = {
    id: submission.id,
    title: 'Edited on another device',
    date: '2026-11-26 00:00:00.000Z',
    verse_refs: ['Matthew 14:29'],
    content: '<p>Server version.</p>',
  }
  const server: Transport = {
    async create() {
      throw new ClientResponseError({
        status: 400,
        response: { data: { id: { code: 'validation_not_unique' } } },
      })
    },
    async get() {
      return changed
    },
  }

  assert.deepEqual(await syncBibleNoteCreate(submission, server), { status: 'conflict', server: changed })
})

test('returns the created note as a conflict when create returns different note values', async () => {
  const mismatched = { ...submission.values, title: '' }
  const server: Transport = {
    async create(note) {
      return { ...note, title: '' }
    },
    async get() {
      throw new ClientResponseError({ status: 404 })
    },
  }

  const result = await syncBibleNoteCreate(submission, server)
  assert.equal(result.status, 'conflict')
  if (result.status === 'conflict') {
    assert.equal(result.server.title, mismatched.title)
  }
})

test('reports deletion only when duplicate create is followed by 404', async () => {
  const duplicate: Transport = {
    async create() {
      throw new ClientResponseError({
        status: 400,
        response: { data: { id: { code: 'validation_not_unique' } } },
      })
    },
    async get() {
      throw new ClientResponseError({ status: 404 })
    },
  }
  assert.deepEqual(await syncBibleNoteCreate(submission, duplicate), { status: 'deleted' })

  for (const status of [0, 401, 408, 429, 500, 503]) {
    const transient: Transport = {
      async create() {
        throw new ClientResponseError({
          status: 400,
          response: { data: { id: { code: 'validation_not_unique' } } },
        })
      },
      async get() {
        throw new ClientResponseError({ status })
      },
    }
    assert.deepEqual(await syncBibleNoteCreate(submission, transient), { status: 'waiting' })
  }

  const forbidden: Transport = {
    async create() {
      throw new ClientResponseError({
        status: 400,
        response: { data: { id: { code: 'validation_not_unique' } } },
      })
    },
    async get() {
      throw new ClientResponseError({ status: 403 })
    },
  }
  assert.deepEqual(await syncBibleNoteCreate(submission, forbidden), { status: 'needsAttention' })
})

test('a transport timeout with no HTTP status stays queued', async () => {
  const transport: Transport = {
    async create() { throw new DOMException('Request timed out', 'TimeoutError') },
    async get() { throw new Error('Unexpected read') },
  }
  assert.deepEqual(await syncBibleNoteCreate(submission, transport), { status: 'waiting' })
})
