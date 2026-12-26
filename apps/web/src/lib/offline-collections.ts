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

export function matchesCollectionFilters(values: CollectionValues, filters: CollectionFilters) {
  const search = filters.search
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
}

export function searchCollection<T extends CollectionNote>(notes: T[], filters: CollectionFilters) {
  const page = filters.page ?? 1
  const perPage = filters.per_page ?? 20
  const matches = notes.filter(note => matchesCollectionFilters(note, filters)).sort((a, b) => b.date.slice(0, 10).localeCompare(a.date.slice(0, 10)) ||
    (b.updated_at ?? '').replace('T', ' ').localeCompare((a.updated_at ?? '').replace('T', ' ')) || a.id.localeCompare(b.id))
  return {
    items: matches.slice((page - 1) * perPage, page * perPage),
    totalItems: matches.length,
    totalPages: Math.ceil(matches.length / perPage),
    page,
  }
}

export type CollectionSubmission = {
  session?: string
  afterRevision?: string
  savedAt?: number
  id: string
  revision: string
  base: CollectionNote | null
  values: CollectionValues
  attempted?: boolean
}

export type CollectionDraft = { base: CollectionNote | null; values: CollectionValues; savedAt?: number; afterRevision?: string; revision?: string }
export type CollectionDraftClaim = { owner?: string; draft: CollectionDraft }
export type CollectionWork = {
  draft?: CollectionDraft
  drafts?: Record<string, CollectionDraft>
  queued?: CollectionSubmission
  next?: CollectionSubmission
  competing?: CollectionSubmission[]
  conflict?: { server: CollectionNote | null; unavailable?: boolean }
  rejected?: boolean
  saved?: CollectionNote
  savedRevision?: string
  lastSubmittedAt?: number
  savedSession?: string
  deleted?: boolean
  copyingUnavailable?: boolean
}

export type OfflineCollection = {
  library: CollectionNote[] | null
  records: Record<string, CollectionNote>
  work: Record<string, CollectionWork>
  downloadGeneration?: number
  appliedDownloadGeneration?: number
  deletedIds?: Record<string, true>
  absentIds?: Record<string, true>
  lastDownloadAt?: number
}

export function latestCollectionDraftEntry(work: CollectionWork | undefined, session?: string): CollectionDraftClaim | undefined {
  const own = session && work?.drafts?.[session]
  if (session && own) return { owner: session, draft: own }
  const entry = Object.entries(work?.drafts ?? {}).sort(([, a], [, b]) => (b.savedAt ?? 0) - (a.savedAt ?? 0))[0]
  if (entry) return { owner: entry[0], draft: entry[1] }
  return work?.draft ? { draft: work.draft } : undefined
}

export function currentCollectionDraft(work: CollectionWork | undefined, session: string) {
  const entry = latestCollectionDraftEntry(work, session)
  const submitted = work?.next ?? work?.queued
  const savedAt = Math.max(submitted?.savedAt ?? 0, work?.lastSubmittedAt ?? 0)
  return entry && (entry.owner === session || (entry.draft.savedAt ?? 0) >= savedAt) ? entry : undefined
}

export function latestCollectionDraft(work: CollectionWork | undefined, session?: string) {
  return latestCollectionDraftEntry(work, session)?.draft
}

// Transfer a visible recovered draft only if the captured version still
// matches. Its previous tab may have typed a new version in the meantime.
export function claimCollectionDraft(work: CollectionWork, session: string | undefined, claim: CollectionDraftClaim | undefined) {
  if (!claim || !session || claim.owner === session) return work
  const current = claim.owner ? work.drafts?.[claim.owner] : work.draft
  if (!current || (claim.draft.revision ? current.revision !== claim.draft.revision
      : current.savedAt !== claim.draft.savedAt || current.base?.id !== claim.draft.base?.id ||
        current.base?.updated_at !== claim.draft.base?.updated_at ||
        !sameCollectionValues(current.values, claim.draft.values))) return work
  if (!claim.owner) return { ...work, draft: undefined }
  const drafts = { ...work.drafts }
  delete drafts[claim.owner]
  return { ...work, drafts }
}

export function hasMeaningfulSermon(values: CollectionValues) {
  const content = values.content.replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;/gi, ' ').trim()
  return !!(content || [values.title, values.pastor, values.campus].some((value) => value?.trim() && value.trim() !== '?'))
}

// Older sermon editors used the shared 'new' key. Make that durable draft
// reachable under its own ID without submitting it or pre-filling New Sermon.
export function recoverLegacySermonDraft(state: OfflineCollection, createId: () => string): OfflineCollection {
  const previous = state.work.new
  if (!previous || previous.queued || previous.next || previous.conflict) return state
  const draft = latestCollectionDraft(previous)
  if (!draft || !hasMeaningfulSermon(draft.values)) return state
  const id = createId()
  if (state.work[id] || state.records[id] || state.library?.some((note) => note.id === id)) return state
  const work = { ...state.work, [id]: previous }
  delete work.new
  return { ...state, work }
}

export function collectionConflictToken(work: CollectionWork | undefined) {
  if (!work?.conflict || !work.queued) return undefined
  return JSON.stringify([
    work.queued.revision, work.next?.revision, work.competing?.map((job) => job.revision),
    work.conflict.server?.id, work.conflict.server?.updated_at, work.conflict.unavailable,
  ])
}

export function removeCollectionRecord(state: OfflineCollection, id: string): OfflineCollection {
  const records = { ...state.records }
  delete records[id]
  return { ...state, records, library: state.library?.filter((note) => note.id !== id) ?? null,
    deletedIds: { ...state.deletedIds, [id]: true } }
}

export function sameCollectionValues(left: CollectionValues, right: CollectionValues) {
  const value = (input: unknown) => input === '?' || input === '<p></p>' || input === undefined ? '' : input
  return (Object.keys(right) as (keyof CollectionValues)[]).every((key) => value(left[key]) === value(right[key]))
}

export function queueCollectionSave(current: CollectionWork, submission: CollectionSubmission): CollectionWork {
  const { session } = submission
  const drafts = { ...current.drafts }
  const ownDraft = session && drafts[session]
  if (session && ownDraft && sameCollectionValues(ownDraft.values, submission.values)) delete drafts[session]
  const base = { ...current, drafts, draft: session ? current.draft : undefined }
  const queued = current.queued
  const followsQueued = !!queued && (!!session && queued.session === session ||
    !!submission.afterRevision && [queued.revision, current.next?.revision].includes(submission.afterRevision))
  if (queued && (!followsQueued || current.conflict)) {
    const competing = (current.competing ?? []).filter((job) => !session || job.session !== session)
    return { ...base, competing: [...competing, submission] }
  }
  if (queued?.attempted && !current.rejected) return { ...base, next: submission }
  return { ...base, queued: submission, next: undefined, rejected: false }
}

export function acknowledgeCollectionSave(state: OfflineCollection, key: string, revision: string, saved: CollectionNote): OfflineCollection {
  const work = state.work[key]
  if (work?.queued?.revision !== revision) return state
  const submitted = work.queued
  const sameBase = (base: CollectionNote | null) => base?.id === submitted.base?.id &&
    base?.updated_at === submitted.base?.updated_at
  const rebase = (job: CollectionSubmission | undefined) => job &&
    (job.afterRevision === revision || !!submitted.session && job.session === submitted.session) &&
    (sameBase(job.base) || work.deleted || work.copyingUnavailable) ? { ...job, id: saved.id, base: saved } : job
  const session = submitted.session
  const drafts = { ...work.drafts }
  if (session && drafts[session] && (sameBase(drafts[session].base) || work.deleted || work.copyingUnavailable)) {
    drafts[session] = { ...drafts[session], base: saved }
  }
  const competing = work.competing ?? []
  const queued = rebase(work.next) ?? competing[0]
  const savedWork = {
    draft: work.draft,
    drafts,
    queued,
    competing: work.next ? competing : competing.slice(1),
    saved,
    savedRevision: revision,
    lastSubmittedAt: submitted.savedAt,
    savedSession: session,
  }
  const replaced = (work.deleted || work.copyingUnavailable) && saved.id !== key
  const destination = state.work[saved.id]
  const existing = state.records[saved.id] ?? state.library?.find((note) => note.id === saved.id)
  const confirmed = existing && existing.updated_at > saved.updated_at ? existing : saved
  const alive = !state.deletedIds?.[saved.id] && !state.absentIds?.[saved.id]
  return {
    ...state,
    records: alive ? { ...state.records, [saved.id]: confirmed } : state.records,
    library: state.library && alive ? [...state.library.filter((note) => note.id !== saved.id), confirmed] : state.library,
    work: replaced && !destination
      ? { ...state.work, [key]: { deleted: work.deleted, saved }, [saved.id]: savedWork }
      : { ...state.work, [key]: savedWork },
  }
}

// A refresh may remove the server record while the device still owns a draft
// or a submission. Keep that work reachable without changing server pagination.
export function collectionRecoveryLinks(state: OfflineCollection | undefined, visible: { id: string }[]) {
  const listed = new Set(visible.map(({ id }) => id))
  return Object.entries(state?.work ?? {}).flatMap(([id, work]) => {
    const values = (latestCollectionDraft(work) ?? work.next ?? work.queued)?.values
    if (!values || id === 'new' || listed.has(id) || (work.queued && listed.has(work.queued.id))) return []
    return [{ id, values }]
  })
}
