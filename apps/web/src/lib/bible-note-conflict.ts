import type { BibleNote } from '@bible-notes/shared'
import type { BibleNoteEdit, BibleNoteEdits } from './offline-bible-note-storage'
import type { BibleNoteValues } from './offline-bible-note-sync'

export type BibleNoteConflictChoice =
  | { kind: 'keep-local'; revision: string }
  | { kind: 'keep-server' }
  | { kind: 'save-as-new'; id: string; revision: string }
  | { kind: 'keep-deletion' }

export function sameBibleNoteValues(first: BibleNoteValues, second: BibleNoteValues) {
  return first.title === second.title && first.date === second.date && first.content === second.content &&
    first.verseInput === second.verseInput && JSON.stringify(first.verse_refs) === JSON.stringify(second.verse_refs)
}

export function resolveBibleNoteConflict(
  edit: BibleNoteEdit | undefined,
  reviewedToken: string,
  choice: BibleNoteConflictChoice,
): BibleNoteEdit | undefined {
  if (!edit?.queued || edit.conflict?.token !== reviewedToken) return

  const { queued, conflict } = edit
  const remaining = { ...edit, queued: undefined, conflict: undefined, needsAttention: false }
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
        queued: { ...queued, revision: choice.revision, attempted: false },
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
  }
  if (!queued.create) return { ...edits, [id]: confirmed }

  // Another tab can already have started work on the replacement note.
  const existing = edits[note.id]
  const deleted: BibleNoteEdit = { base: edit.base, originalDeleted: true, replacementId: note.id }
  return existing?.draft || existing?.queued
    ? { ...edits, [id]: { ...deleted, draft, draftBase, draftSession } }
    : { ...edits, [id]: deleted, [note.id]: confirmed }
}
