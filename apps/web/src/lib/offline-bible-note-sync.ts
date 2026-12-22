import { ClientResponseError } from 'pocketbase'
import type PocketBase from 'pocketbase'

export type BibleNoteValues = {
  title: string
  date: string
  verse_refs: string[]
  content: string
  verseInput: string
}

export type BibleNoteSubmission = {
  id: string
  revision: string
  values: BibleNoteValues
}

export function createBibleNoteId() {
  // PocketBase primary keys use 15 lowercase alphanumeric characters.
  return Array.from(crypto.getRandomValues(new Uint8Array(15)), (byte) => (byte % 36).toString(36)).join('')
}

type NotePayload = Omit<BibleNoteValues, 'verseInput'>
type CreatedNote = NotePayload & { id: string }
type CreateRequest = { id: string; revision: string; values: NotePayload }
type CreateTransport<T extends CreatedNote = CreatedNote> = {
  create: (submission: CreateRequest) => Promise<T>
}

export type CreateSyncResult<T extends CreatedNote = CreatedNote> =
  | { status: 'synced'; note: T }
  | { status: 'waiting' }
  | { status: 'rejected' }
  | { status: 'conflict'; server: T }
  | { status: 'deleted' }
  | { status: 'needsAttention' }

export function bibleNoteCreateTransport<T extends CreatedNote>(pb: Pick<PocketBase, 'send'>): CreateTransport<T> {
  return {
    create: ({ id, revision, values }) => pb.send<T>(`/api/bible-notes/${encodeURIComponent(id)}/offline-create`, {
      method: 'POST',
      requestKey: null,
      body: { revision, values },
    }),
  }
}

function isNote<T extends CreatedNote>(note: unknown, id: string): note is T {
  if (!note || typeof note !== 'object') return false
  const record = note as Partial<CreatedNote>
  return record.id === id && typeof record.title === 'string' && typeof record.date === 'string' &&
    typeof record.content === 'string' && Array.isArray(record.verse_refs) &&
    record.verse_refs.every(ref => typeof ref === 'string')
}

export async function syncBibleNoteCreate<T extends CreatedNote>(
  submission: BibleNoteSubmission,
  transport: CreateTransport<T>,
): Promise<CreateSyncResult<T>> {
  const { id, revision, values: { title, date, verse_refs, content } } = submission
  const matchesSubmission = (note: CreatedNote) =>
    note.title === title &&
    note.date.slice(0, 10) === date.slice(0, 10) &&
    note.content === content &&
    JSON.stringify(note.verse_refs) === JSON.stringify(verse_refs)

  try {
    const note = await transport.create({ id, revision, values: { title, date, verse_refs, content } })
    if (!isNote<T>(note, id)) return { status: 'needsAttention' }
    return matchesSubmission(note) ? { status: 'synced', note } : { status: 'conflict', server: note }
  } catch (error) {
    const status = error instanceof ClientResponseError ? error.status : undefined
    const response = error instanceof ClientResponseError ? error.response : undefined
    if (status === 404 && response?.code === 'bible_note_deleted') return { status: 'deleted' }
    if (status === 409 && response?.code === 'bible_note_changed' && isNote<T>(response.data?.note, id)) {
      const server = response.data.note as T
      // Older client versions did not attach a submission revision to creates.
      // If the contents match exactly, no reconciliation is needed.
      return matchesSubmission(server) ? { status: 'synced', note: server } : { status: 'conflict', server }
    }
    // An older backend may not have the guarded endpoint yet. Never fall
    // back to a raw create: it cannot prove that the ID wasn't deleted.
    if (status === undefined || status === 0 || status === 401 || status === 404 ||
        status === 408 || status === 429 || status >= 500) return { status: 'waiting' }
    return { status: status === 400 ? 'rejected' : 'needsAttention' }
  }
}
