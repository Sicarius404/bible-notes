import type { BibleNote, BibleNoteSearchParams } from '@bible-notes/shared'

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
