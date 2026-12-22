import assert from 'node:assert/strict'
import test from 'node:test'
import { ClientResponseError } from 'pocketbase'
// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { bibleNoteCreateTransport, syncBibleNoteCreate, type BibleNoteSubmission } from './offline-bible-note-sync.ts'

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

const { verseInput: _draftOnlyText, ...expectedValues } = submission.values
const note = { ...expectedValues, id: submission.id, date: '2026-11-26 00:00:00.000Z' }

test('guarded create sends the stable id, revision and submitted values', async () => {
  let calls = 0
  const transport = bibleNoteCreateTransport<typeof note>({
    async send<T>(path: string, options: unknown) {
      calls++
      assert.equal(path, `/api/bible-notes/${submission.id}/offline-create`)
      assert.deepEqual(options, {
        method: 'POST', requestKey: null,
        body: { revision: submission.revision, values: expectedValues },
      })
      if (calls === 1) throw new ClientResponseError({ status: 0 })
      return note as T
    },
  })
  assert.deepEqual(await syncBibleNoteCreate(submission, transport), { status: 'waiting' })
  assert.deepEqual(await syncBibleNoteCreate(submission, transport), { status: 'synced', note })
  assert.equal(calls, 2)
})

test('review a changed note, but accept identical contents created by an older client', async () => {
  const changed = { ...note, title: 'New remote title' }
  for (const server of [changed, note]) {
    const result = await syncBibleNoteCreate(submission, {
      async create() {
        throw new ClientResponseError({ status: 409, response: { code: 'bible_note_changed', data: { note: server } } })
      },
    })
    assert.deepEqual(result, server === note ? { status: 'synced', note } : { status: 'conflict', server })
  }
})

test('only the owned receipt response denotes deletion, not a bare 404 or expired session', async () => {
  for (const [status, code, expected] of [
    [404, 'bible_note_deleted', 'deleted'],
    [404, undefined, 'waiting'],
    [401, undefined, 'waiting'],
    [408, undefined, 'waiting'],
    [429, undefined, 'waiting'],
    [500, undefined, 'waiting'],
    [400, undefined, 'rejected'],
    [409, undefined, 'needsAttention'],
  ] as const) {
    const result = await syncBibleNoteCreate(submission, {
      async create() { throw new ClientResponseError({ status, response: code ? { code } : {} }) },
    })
    assert.deepEqual(result, { status: expected })
  }
})

test('neither a malformed response nor a different record can confirm the submission', async () => {
  for (const server of [{ ...note, id: 'anothernoteid12' }, { ...note, date: undefined }]) {
    const result = await syncBibleNoteCreate(submission, {
      async create() { return server as typeof note },
    })
    assert.deepEqual(result, { status: 'needsAttention' })
  }
})
