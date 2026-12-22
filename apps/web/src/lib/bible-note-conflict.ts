import type { BibleNote } from '@bible-notes/shared'
import type { BibleNoteCreation, BibleNoteEdit, BibleNoteEdits } from './offline-bible-note-storage'
import type { BibleNoteValues } from './offline-bible-note-sync'

export type BibleNoteConflictChoice =
  | { kind: 'keep-local'; revision: string }
  | { kind: 'keep-server' }
  | { kind: 'save-as-new'; id: string; revision: string }
  | { kind: 'keep-deletion' }

export type CompetingBibleNoteSaveChoice =
  | { kind: 'keep-existing' }
  | { kind: 'keep-incoming'; revision: string }

export function sameBibleNoteValues(first: BibleNoteValues, second: BibleNoteValues) {
  return first.title === second.title && first.date === second.date && first.content === second.content &&
    first.verseInput === second.verseInput && JSON.stringify(first.verse_refs) === JSON.stringify(second.verse_refs)
}

// This captures what the visible Save button is committing. A background
// acknowledgement can turn Save Note into Save as New before a stale click
// reaches IndexedDB; that click must not publish a second ID.
export function bibleCreationSaveState(creation: BibleNoteCreation) {
  return JSON.stringify([creation.syncedId, creation.conflictId, creation.queued?.revision, creation.next?.revision])
}

export function bibleCreationSaveNeedsReview(reviewedState: string | undefined, current: BibleNoteCreation) {
  return reviewedState !== undefined && reviewedState !== bibleCreationSaveState(current)
}

// Claim the draft snapshot this editor opened. An already-open editor with
// a stale snapshot must write an independent local recovery copy.
export function bibleCreationWriteKey(creationId: string, writer: string,
  reviewedEpoch: string | undefined, current: BibleNoteCreation) {
  return creationId !== writer && current.writer !== writer && current.writerEpoch !== reviewedEpoch
    ? writer : creationId
}

export function preserveBibleEditorDraft(edit: BibleNoteEdit, session: string, base: BibleNote,
  baseline: BibleNoteValues | undefined, values?: BibleNoteValues): BibleNoteEdit {
  const otherDrafts = { ...edit.otherDrafts }
  const restored = Object.entries(otherDrafts).find(([, draft]) =>
    baseline && sameBibleNoteValues(draft.values, baseline))
  const ownsPrimary = !!edit.draft && (edit.draftSession === session ||
    (!!baseline && sameBibleNoteValues(edit.draft, baseline)))

  delete otherDrafts[session]
  if (restored) delete otherDrafts[restored[0]]
  if (values && edit.draft && !ownsPrimary) {
    // Two editors can have unsent text even if neither submitted a save.
    // Keep a separately recoverable copy rather than replacing the other tab.
    otherDrafts[session] = { values, base }
    return { ...edit, otherDrafts }
  }
  const variants = Object.keys(otherDrafts).length ? otherDrafts : undefined
  if (values) return { ...edit, draft: values, draftBase: base, draftSession: session, otherDrafts: variants }
  if (ownsPrimary) return { ...edit, draft: undefined, draftBase: undefined, draftSession: undefined, otherDrafts: variants }
  return { ...edit, otherDrafts: variants }
}

export function resolveCompetingBibleNoteSave(
  edit: BibleNoteEdit | undefined,
  reviewedToken: string,
  choice: CompetingBibleNoteSaveChoice,
): BibleNoteEdit | undefined {
  const competing = edit?.competingSave
  if (!edit || !competing || competing.token !== reviewedToken) return

  const [nextSubmission, ...remainingSubmissions] = competing.additional ?? []
  const keepIncoming = choice.kind === 'keep-incoming'
  const cleared: BibleNoteEdit = {
    ...edit,
    competingSave: nextSubmission ? {
      token: crypto.randomUUID(),
      submission: nextSubmission,
      ...(remainingSubmissions.length ? { additional: remainingSubmissions } : {}),
    } : undefined,
    needsAttention: !!edit.conflict || !!nextSubmission,
    conflict: edit.conflict && { ...edit.conflict, token: crypto.randomUUID() },
  }
  if (!keepIncoming) return cleared

  const { submission } = competing
  const base = edit.conflict?.server ?? edit.base
  return {
    ...cleared,
    base,
    next: undefined,
    queued: {
      id: base.id,
      revision: choice.revision,
      values: submission.values,
      session: submission.session,
      attempted: false,
      create: false,
    },
  }
}

export function resolveBibleNoteConflict(
  edit: BibleNoteEdit | undefined,
  reviewedToken: string,
  choice: BibleNoteConflictChoice,
): BibleNoteEdit | undefined {
  if (edit?.competingSave || !edit?.queued || edit.conflict?.token !== reviewedToken) return

  const { conflict } = edit
  const queued = edit.next ?? edit.queued
  const remaining = { ...edit, next: undefined, queued: undefined, conflict: undefined, needsAttention: !!edit.competingSave }
  if (remaining.draft) remaining.draftBase ??= edit.base
  const serverValues = conflict.server && {
    ...conflict.server, date: conflict.server.date.slice(0, 10), verseInput: '',
  }
  // A form event can duplicate either already represented version as a
  // draft. Keep only genuinely different unsubmitted text after choosing.
  const isRepresented = (values: BibleNoteValues) => sameBibleNoteValues(values, queued.values) ||
    (choice.kind === 'keep-server' && !!serverValues && sameBibleNoteValues(values, serverValues))
  if (remaining.draft && isRepresented(remaining.draft)) {
    remaining.draft = undefined
    remaining.draftBase = undefined
    remaining.draftSession = undefined
  }
  if (remaining.otherDrafts) {
    const drafts = Object.fromEntries(Object.entries(remaining.otherDrafts).filter(([, item]) => !isRepresented(item.values)))
    remaining.otherDrafts = Object.keys(drafts).length ? drafts : undefined
  }
  if (conflict.server) {
    if (choice.kind === 'keep-server') return { ...remaining, base: conflict.server }
    if (choice.kind === 'keep-local') {
      return {
        ...remaining,
        base: conflict.server,
        queued: { ...queued, id: conflict.server.id, revision: choice.revision, attempted: false, create: false },
      }
    }
    return
  }

  if (choice.kind === 'keep-deletion') {
    const unavailable = { ...remaining, originalDeleted: !conflict.missing, originalMissing: conflict.missing }
    return conflict.missing
      ? preserveBibleEditorDraft(unavailable, `unavailable-${queued.revision}`, edit.base, undefined, queued.values)
      : unavailable
  }
  if (choice.kind === 'save-as-new') {
    return {
      ...remaining,
      originalDeleted: !conflict.missing,
      originalMissing: conflict.missing,
      queued: { ...queued, id: choice.id, revision: choice.revision, attempted: false, create: true },
    }
  }
}

export function confirmBibleNoteEdit(
  edits: BibleNoteEdits,
  id: string,
  revision: string,
  note: BibleNote,
): BibleNoteEdits {
  const edit = edits[id]
  if (edit?.queued?.revision !== revision) return edits
  const { draft, draftBase, draftSession, queued } = edit
  const sameEditorAndBase = !!queued.session && draftSession === queued.session && draftBase &&
    draftBase.id === edit.base.id && draftBase.updated_at === edit.base.updated_at &&
    draftBase.title === edit.base.title && draftBase.date === edit.base.date &&
    draftBase.content === edit.base.content && JSON.stringify(draftBase.verse_refs) === JSON.stringify(edit.base.verse_refs)
  const confirmed: BibleNoteEdit = {
    base: note,
    draft,
    draftBase: draft ? (queued.create || sameEditorAndBase ? note : draftBase ?? edit.base) : undefined,
    draftSession,
    otherDrafts: edit.otherDrafts,
    syncedSession: queued.session,
    competingSave: edit.competingSave && { ...edit.competingSave, token: crypto.randomUUID() },
    needsAttention: !!edit.competingSave,
  }
  if (edit.next) {
    const { revision: nextRevision, values, session, base } = edit.next
    confirmed.queued = { id: note.id, revision: nextRevision, values, session }
    // Never silently rebase another editor's stale submission.
    if (!queued.create && (session !== queued.session || base.id !== edit.base.id || base.updated_at !== edit.base.updated_at)) {
      confirmed.base = base
    }
  }
  if (!queued.create) return { ...edits, [id]: confirmed }

  // Another tab can already have started work on the replacement note.
  const existing = edits[note.id]
  const deleted: BibleNoteEdit = { base: edit.base, originalDeleted: !edit.originalMissing, originalMissing: edit.originalMissing, replacementId: note.id, otherDrafts: edit.otherDrafts }
  if (!existing?.draft && !existing?.queued && !existing?.competingSave && !Object.keys(existing?.otherDrafts ?? {}).length) {
    return { ...edits, [id]: deleted, [note.id]: confirmed }
  }

  const deletedWithDraft: BibleNoteEdit = draft
    ? { ...deleted, draft, draftBase, draftSession }
    : deleted
  const followUp = edit.next

  // Keep the destination draft and its base, even when a different
  // editor submitted the replacement.
  const destinationEdit = existing.queued || existing.competingSave ? existing
    : { ...existing, syncedSession: existing.syncedSession ?? queued.session }
  const destination = followUp
    ? mergeQueuedSave(destinationEdit, { ...followUp, id: note.id, base: note })
    : destinationEdit
  return { ...edits, [id]: deletedWithDraft, [note.id]: destination }
}

// Both create and replacement acknowledgements can meet a queued save
// from another tab. Keep the submitted values until the user chooses.
export function mergeQueuedSave(
  existing: BibleNoteEdit | undefined, submission: NonNullable<BibleNoteEdit['next']>,
): BibleNoteEdit {
  const { base, ...queued } = submission
  if (!existing) return { base, queued }
  const competing = existing.competingSave
  const current = existing.next ?? existing.queued
  if ((current && sameBibleNoteValues(current.values, submission.values)) ||
    (competing && [competing.submission, ...(competing.additional ?? [])]
      .some((saved) => sameBibleNoteValues(saved.values, submission.values)))) return existing
  if (!existing.queued && !competing) return { ...existing, base, queued }
  return {
    ...existing,
    needsAttention: true,
    competingSave: competing
      ? { ...competing, additional: [...(competing.additional ?? []), submission] }
      : { token: crypto.randomUUID(), submission },
  }
}

// A retry can discover a remote change after another tab has already
// opened the created note. Resolve competing local submissions first.
export function mergeCreateConflict(existing: BibleNoteEdit | undefined, incoming: BibleNoteEdit): BibleNoteEdit {
  const submitted = incoming.next ?? incoming.queued
  if (!existing || !submitted) return incoming
  const draft = existing.draft ? {
    draft: existing.draft, draftSession: existing.draftSession, draftBase: existing.draftBase ?? existing.base,
  } : {}
  const otherDrafts = { ...incoming.otherDrafts, ...existing.otherDrafts }
  if (!existing.queued) {
    // A new primary replaces the confirmed version shown during review.
    // Invalidate the previous choice and preserve the full incoming queue.
    return {
      ...incoming, ...draft, otherDrafts,
      competingSave: existing.competingSave && { ...existing.competingSave, token: crypto.randomUUID() },
    }
  }
  return mergeQueuedSave({
    ...incoming,
    ...draft,
    otherDrafts,
    queued: existing.queued,
    next: existing.next,
    competingSave: existing.competingSave,
  }, { ...submitted, base: incoming.base })
}

export function recordBibleNoteCreateConflict(
  edits: BibleNoteEdits,
  id: string,
  revision: string,
  server: BibleNote,
): BibleNoteEdits {
  const latest = edits[id]
  if (latest?.queued?.revision !== revision) return edits
  const existing = edits[server.id]
  const deleted: BibleNoteEdit = { base: latest.base, originalDeleted: !latest.originalMissing,
    originalMissing: latest.originalMissing, replacementId: server.id }
  const conflictEdit: BibleNoteEdit = {
    base: server,
    queued: { ...latest.queued, id: server.id, attempted: true, create: true },
    ...(latest.next ? { next: { ...latest.next, id: server.id, base: server } } : {}),
    ...(latest.draft ? { draft: latest.draft, draftBase: server, draftSession: latest.draftSession } : {}),
    otherDrafts: latest.otherDrafts,
    needsAttention: true,
    conflict: { token: crypto.randomUUID(), server },
  }
  return {
    ...edits,
    [id]: existing?.draft && latest.draft
      ? { ...deleted, draft: latest.draft, draftBase: latest.draftBase, draftSession: latest.draftSession }
      : deleted,
    [server.id]: mergeCreateConflict(existing, conflictEdit),
  }
}
