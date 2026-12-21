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

  const cleared: BibleNoteEdit = {
    ...edit,
    competingSave: undefined,
    needsAttention: !!edit.conflict,
    conflict: edit.conflict && { ...edit.conflict, token: crypto.randomUUID() },
  }
  if (choice.kind === 'keep-existing') return cleared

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
  competingToken?: string,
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

  if (!existing.queued) {
    // Preserve destination draft C with its original base, and move follow-up save B to the replacement.
    const merged: BibleNoteEdit = {
      ...existing,
      base: followUp ? note : existing.base,
      ...(followUp ? { queued: { id: note.id, revision: followUp.revision, values: followUp.values, session: followUp.session } } : {}),
      syncedSession: existing.syncedSession ?? queued.session,
    }
    return { ...edits, [id]: deletedWithDraft, [note.id]: merged }
  }

  if (!followUp || sameBibleNoteValues((existing.next ?? existing.queued).values, followUp.values)) {
    return { ...edits, [id]: deletedWithDraft, [note.id]: existing }
  }

  // Destination already has its own queued save: retain both submissions durably
  // and pause syncing until the user chooses before overwriting either.
  const merged: BibleNoteEdit = {
    ...existing,
    needsAttention: true,
    competingSave: existing.competingSave ?? {
      token: competingToken ?? crypto.randomUUID(),
      submission: {
        id: note.id,
        revision: followUp.revision,
        values: followUp.values,
        session: followUp.session,
        base: note,
      },
    },
  }
  return { ...edits, [id]: deletedWithDraft, [note.id]: merged }
}

// A retry can discover a remote change after another tab has already
// opened the created note. Resolve competing local submissions first.
export function mergeCreateConflict(existing: BibleNoteEdit | undefined, incoming: BibleNoteEdit): BibleNoteEdit {
  const submitted = incoming.next ?? incoming.queued
  if (!existing || !submitted) return incoming
  const draft = existing.draft ? {
    draft: existing.draft, draftSession: existing.draftSession, draftBase: existing.draftBase ?? existing.base,
  } : {}
  if (!existing.queued) return { ...incoming, ...draft }
  const same = sameBibleNoteValues((existing.next ?? existing.queued).values, submitted.values)
  return {
    ...incoming,
    ...draft,
    queued: existing.queued,
    next: existing.next,
    competingSave: existing.competingSave ?? (same ? undefined : {
      token: crypto.randomUUID(),
      submission: { ...submitted, base: incoming.base },
    }),
  }
}
