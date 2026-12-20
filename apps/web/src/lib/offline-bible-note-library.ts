import type { BibleNote, BibleNoteSearchParams } from '@bible-notes/shared'

export function updateLibraryNote(notes: BibleNote[] | null, previousId: string, note: BibleNote | null) {
  if (!notes) return null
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
