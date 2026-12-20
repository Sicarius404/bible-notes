import type { LegacySermon, Revelation, Sermon, SmallGroupNote } from '@bible-notes/shared'

interface CollectionNotes {
  sermons: Sermon
  small_group_notes: SmallGroupNote
  revelations: Revelation
  legacy_sermons: LegacySermon
}

export type NoteCollection = keyof CollectionNotes
export type CollectionNote<K extends NoteCollection = NoteCollection> = CollectionNotes[K]
export type CollectionValues = Pick<Revelation, 'date' | 'content'> &
  Partial<Pick<LegacySermon, 'title' | 'pastor' | 'campus' | 'service_type'>> &
  Partial<Pick<SmallGroupNote, 'topic' | 'attendees'>>

export const noteCollections = {
  sermons: { path: '/sermons', label: 'Sermons', fields: ['title', 'pastor', 'campus', 'service_type'] },
  small_group_notes: { path: '/small-groups', label: 'Small Groups', fields: ['topic', 'attendees'] },
  revelations: { path: '/revelations', label: 'Revelations', fields: [] },
  legacy_sermons: { path: '/legacy-sermons', label: 'Legacy Sermons', fields: ['title', 'pastor', 'campus', 'service_type'] },
} as const

export type CollectionFilters = {
  search?: string
  date_from?: string
  date_to?: string
  pastor?: string
  campus?: string
  service_type?: string
  topic?: string
  page?: number
  per_page?: number
}

export function collectionValues(collection: NoteCollection, note: CollectionValues): CollectionValues {
  return Object.fromEntries(
    (['date', 'content', ...noteCollections[collection].fields] as const).map((field) => [
      field, field === 'date' ? note.date.slice(0, 10) : note[field],
    ]),
  ) as CollectionValues
}

export function searchCollection<T extends CollectionNote>(notes: T[], filters: CollectionFilters) {
  const page = filters.page ?? 1
  const perPage = filters.per_page ?? 20
  const search = filters.search?.toLowerCase()
  const matches = notes.filter((note) => {
    const values: CollectionValues = note
    const contains = (value: string | undefined, term: string | undefined) =>
      !term || !!value?.toLowerCase().includes(term.toLowerCase())
    const date = values.date.slice(0, 10)
    return (!filters.date_from || date >= filters.date_from) &&
      (!filters.date_to || date <= filters.date_to) &&
      contains(values.pastor, filters.pastor) && contains(values.topic, filters.topic) &&
      contains(values.campus, filters.campus) &&
      (!filters.service_type || values.service_type === filters.service_type) &&
      (!search || [values.title, values.content, values.topic, values.attendees, values.pastor, values.campus]
        .some((value) => contains(value, search)))
  }).sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
  return {
    items: matches.slice((page - 1) * perPage, page * perPage),
    totalItems: matches.length,
    totalPages: Math.ceil(matches.length / perPage),
    page,
  }
}

export type CollectionSubmission = {
  id: string
  revision: string
  base: CollectionNote | null
  values: CollectionValues
  attempted?: boolean
}

export type CollectionWork = {
  draft?: { base: CollectionNote | null; values: CollectionValues }
  queued?: CollectionSubmission
  next?: CollectionSubmission
  conflict?: { server: CollectionNote | null }
  rejected?: boolean
  saved?: CollectionNote
  deleted?: boolean
}

export type OfflineCollection = {
  library: CollectionNote[] | null
  records: Record<string, CollectionNote>
  work: Record<string, CollectionWork>
}

export function acknowledgeCollectionSave(state: OfflineCollection, key: string, revision: string, saved: CollectionNote): OfflineCollection {
  const work = state.work[key]
  if (work?.queued?.revision !== revision) return state
  const matchesBase = (base: CollectionNote | null) => base?.updated_at === work.queued?.base?.updated_at
  const next = work.next
  const draft = work.draft
  const rebase = (base: CollectionNote | null) => matchesBase(base) || work.deleted
  const savedWork = {
    draft: draft && rebase(draft.base) ? { ...draft, base: saved } : draft,
    queued: next && rebase(next.base) ? { ...next, id: saved.id, base: saved } : next,
    saved,
  }
  const replaced = work.deleted && saved.id !== key
  const destination = state.work[saved.id]
  return {
    ...state,
    records: { ...state.records, [saved.id]: saved },
    library: state.library && [...state.library.filter((note) => note.id !== saved.id), saved],
    work: replaced && !destination
      ? { ...state.work, [key]: { deleted: true, saved }, [saved.id]: savedWork }
      : { ...state.work, [key]: savedWork },
  }
}

// A refresh may remove the server record while the device still owns a draft
// or a submission. Keep that work reachable without changing server pagination.
export function collectionRecoveryLinks(state: OfflineCollection | undefined, visible: { id: string }[]) {
  const listed = new Set(visible.map(({ id }) => id))
  return Object.entries(state?.work ?? {}).flatMap(([id, work]) => {
    const values = (work.draft ?? work.next ?? work.queued)?.values
    if (!values || id === 'new' || listed.has(id) || (work.queued && listed.has(work.queued.id))) return []
    return [{ id, values }]
  })
}
