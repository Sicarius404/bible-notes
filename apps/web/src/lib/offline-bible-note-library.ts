import type { BibleNote, BibleNoteSearchParams } from '@bible-notes/shared'

// Existing installations store complete libraries as arrays. Before the first
// download, keep confirmations separate from the readiness signal.
export type LibrarySnapshot = BibleNote[] | { partial: BibleNote[] } | null

export function libraryRecords(snapshot: LibrarySnapshot) {
  return Array.isArray(snapshot) ? snapshot : snapshot?.partial ?? []
}

export function updateLibraryNote(snapshot: LibrarySnapshot, previousId: string, note: BibleNote | null): LibrarySnapshot {
  const notes = updateRecords(libraryRecords(snapshot), previousId, note)
  return Array.isArray(snapshot) ? notes : { partial: notes }
}

function updateRecords(notes: BibleNote[], previousId: string, note: BibleNote | null) {
  const remaining = notes.filter((item) => item.id !== previousId || item.id === note?.id)
  if (!note) return remaining
  const current = remaining.find((item) => item.id === note.id)
  if (!current) return [...remaining, note]
  return remaining.map((item) => item.id === note.id && item.updated_at <= note.updated_at ? note : item)
}

export function searchBibleNoteLibrary(notes: BibleNote[], filters: BibleNoteSearchParams) {
  const page = filters.page ?? 1
  const perPage = filters.per_page ?? 20
  const search = filters.search?.toLowerCase()
  const verse = filters.verse_ref?.toLowerCase()
  const matches = notes.filter((note) => {
    const date = note.date.slice(0, 10)
    const verses = note.verse_refs.join(' ').toLowerCase()
    return (!filters.date_from || date >= filters.date_from) &&
      (!filters.date_to || date <= filters.date_to) &&
      (!verse || verses.includes(verse)) &&
      (!search || verses.includes(search) || note.title.toLowerCase().includes(search) ||
        note.content.toLowerCase().includes(search))
  }).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
  return {
    items: matches.slice((page - 1) * perPage, page * perPage),
    totalItems: matches.length,
    totalPages: Math.ceil(matches.length / perPage),
    page,
  }
}

// A reconnect can start a full download and flush the save queue together.
// A record absent from the response is only a deletion if it hasn't changed
// locally since that download started.
export function mergeLibraryDownload<T extends { id: string; updated_at: string }>(
  before: T[] | null, current: T[] | null, notes: T[],
) {
  const remaining = new Map(current?.map((note) => [note.id, note]))
  const merged = notes.map((note) => {
    const local = remaining.get(note.id)
    remaining.delete(note.id)
    return local && local.updated_at > note.updated_at ? local : note
  })
  if (remaining.size) {
    for (const note of before ?? []) {
      if (remaining.get(note.id)?.updated_at === note.updated_at) remaining.delete(note.id)
    }
    for (const note of remaining.values()) merged.push(note)
  }
  return merged
}
