import { ClientResponseError } from 'pocketbase'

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
type CreateTransport = {
  create: (note: NotePayload & { id: string }) => Promise<NotePayload>
  get: (id: string) => Promise<NotePayload>
}

function statusOf(error: unknown): number | undefined {
  return error instanceof ClientResponseError ? error.status : undefined
}

function isRetryable(status: number | undefined): boolean {
  return status === 0 || status === 401 || status === 408 || status === 429 || (status ?? 0) >= 500
}

export async function syncBibleNoteCreate(
  submission: BibleNoteSubmission,
  transport: CreateTransport,
): Promise<'synced' | 'waiting' | 'needsAttention' | 'rejected'> {
  const { id, values: { title, date, verse_refs, content } } = submission
  const matchesSubmission = (note: NotePayload) =>
    note.title === title &&
    note.date.slice(0, 10) === date &&
    note.content === content &&
    JSON.stringify(note.verse_refs) === JSON.stringify(verse_refs)

  try {
    const note = await transport.create({ id, title, date, verse_refs, content })
    return matchesSubmission(note) ? 'synced' : 'needsAttention'
  } catch (error) {
    const status = statusOf(error)
    if (isRetryable(status)) return 'waiting'
    const duplicateId = error instanceof ClientResponseError &&
      error.response.data?.id?.code === 'validation_not_unique'
    if (!duplicateId && status !== 409) {
      return status === 400 ? 'rejected' : 'needsAttention'
    }
  }

  // A previous attempt may have committed even though its response was lost.
  // Only clear the queue if PocketBase has the version that was submitted.
  try {
    const note = await transport.get(id)
    return matchesSubmission(note) ? 'synced' : 'needsAttention'
  } catch (error) {
    return isRetryable(statusOf(error)) ? 'waiting' : 'needsAttention'
  }
}
