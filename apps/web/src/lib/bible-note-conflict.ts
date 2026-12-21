import type { BibleNote } from '@bible-notes/shared'
import type { BibleNoteEdit, BibleNoteEdits } from './offline-bible-note-storage'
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
  if (remaining.draft && sameBibleNoteValues(remaining.draft, queued.values)) {
    remaining.draft = undefined
    remaining.draftBase = undefined
    remaining.draftSession = undefined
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

  if (choice.kind === 'keep-deletion') return { ...remaining, originalDeleted: true }
  if (choice.kind === 'save-as-new') {
    return {
      ...remaining,
      originalDeleted: true,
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
    syncedSession: queued.session,
    competingSave: edit.competingSave && { ...edit.competingSave, token: crypto.randomUUID() },
    needsAttention: !!edit.competingSave,
  }
  if (edit.next) {
    const { revision: nextRevision, values, session, base } = edit.next
    confirmed.queued = { id: note.id, revision: nextRevision, values, session }
    // Never silently rebase another editor's stale submission.
    if (!queued.create && (base.id !== edit.base.id || base.updated_at !== edit.base.updated_at)) {
      confirmed.base = base
    }
  }
  if (!queued.create) return { ...edits, [id]: confirmed }

  // Another tab can already have started work on the replacement note.
  const existing = edits[note.id]
  const deleted: BibleNoteEdit = { base: edit.base, originalDeleted: true, replacementId: note.id }
  if (!existing?.draft && !existing?.queued && !existing?.competingSave) {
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
  if (!existing.queued) {
    // A new primary replaces the confirmed version shown during review.
    // Invalidate the previous choice and preserve the full incoming queue.
    return {
      ...incoming, ...draft,
      competingSave: existing.competingSave && { ...existing.competingSave, token: crypto.randomUUID() },
    }
  }
  return mergeQueuedSave({
    ...incoming,
    ...draft,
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
  const deleted: BibleNoteEdit = { base: latest.base, originalDeleted: true, replacementId: server.id }
  const conflictEdit: BibleNoteEdit = {
    base: server,
    queued: { ...latest.queued, id: server.id, attempted: true, create: true },
    ...(latest.next ? { next: { ...latest.next, id: server.id, base: server } } : {}),
    ...(latest.draft ? { draft: latest.draft, draftBase: server, draftSession: latest.draftSession } : {}),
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
