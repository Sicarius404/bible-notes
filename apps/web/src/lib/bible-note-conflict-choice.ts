import { createBibleNoteId } from './offline-bible-note-sync'
import type { BibleNoteConflictChoice } from './bible-note-conflict'

export function createBibleNoteConflictChoice(kind: BibleNoteConflictChoice['kind']): BibleNoteConflictChoice {
  if (kind === 'save-as-new') return { kind, id: createBibleNoteId(), revision: crypto.randomUUID() }
  if (kind === 'keep-local') return { kind, revision: crypto.randomUUID() }
  return { kind }
}
