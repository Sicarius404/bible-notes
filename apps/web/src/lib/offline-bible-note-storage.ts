import type { BibleNoteSubmission, BibleNoteValues } from './offline-bible-note-sync'
import type { NoteCollection, OfflineCollection } from './offline-collections'
import type { BibleNote } from '@bible-notes/shared'
import { confirmBibleNoteEdit, mergeCreateConflict, sameBibleNoteValues } from './bible-note-conflict'
import { updateLibraryNote } from './offline-bible-note-library'

export type BibleNoteCreation = {
  draft?: BibleNoteValues
  queued?: BibleNoteSubmission & { attempted?: boolean }
  next?: BibleNoteSubmission
  syncedId?: string
  conflictId?: string
  followUpRevision?: string
  needsAttention?: boolean
}

let database: Promise<IDBDatabase> | undefined

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('bible-notes-offline', 4)
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result
      if (!db.objectStoreNames.contains('bible-note-creation')) db.createObjectStore('bible-note-creation')
      if (oldVersion < 4) db.createObjectStore('offline-collections')
      if (oldVersion < 2) {
        db.createObjectStore('bible-note-library')
        db.createObjectStore('bible-note-edits')
      } else if (oldVersion === 2) {
        // Earlier clients kept only a generic error for guarded writes. Retry
        // those exact submissions once to recover the server version or deletion.
        const cursor = request.transaction?.objectStore('bible-note-edits').openCursor()
        if (cursor) cursor.onsuccess = () => {
          if (!cursor.result) return
          const edits: BibleNoteEdits = cursor.result.value
          for (const edit of Object.values(edits)) {
            if (edit.needsAttention && edit.queued?.attempted) edit.needsAttention = false
          }
          cursor.result.update(edits)
          cursor.result.continue()
        }
      }
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        database = undefined
      }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  }).catch((error) => {
    database = undefined
    throw error
  })
  return database
}

export async function accessBibleNoteCreation(
  account: string,
  change?: (current: BibleNoteCreation) => BibleNoteCreation,
): Promise<BibleNoteCreation> {
  return accessAccountStore('bible-note-creation', account, {}, change)
}

export function accessBibleNoteLibrary(account: string, change?: (notes: BibleNote[] | null) => BibleNote[] | null) {
  return accessAccountStore<BibleNote[] | null>('bible-note-library', account, null, change)
}

export type BibleNoteEdit = {
  base: BibleNote
  draft?: BibleNoteValues
  draftBase?: BibleNote
  draftSession?: string
  queued?: BibleNoteSubmission & { attempted?: boolean; session: string; create?: boolean }
  next?: BibleNoteSubmission & { session: string; base: BibleNote }
  needsAttention?: boolean
  conflict?: { token: string; server: BibleNote | null }
  competingSave?: {
    token: string
    submission: BibleNoteSubmission & { session: string; base: BibleNote }
  }
  originalDeleted?: boolean
  replacementId?: string
  syncedSession?: string
}

export type BibleNoteEdits = Record<string, BibleNoteEdit>

export function accessBibleNoteEdits(account: string, change?: (current: BibleNoteEdits) => BibleNoteEdits) {
  return accessAccountStore('bible-note-edits', account, {}, change)
}

type CreationConfirmation = { creation: BibleNoteCreation; edits?: BibleNoteEdits; library?: BibleNote[] | null }

// Commit the confirmed note and hand any subsequent Save to the guarded edit
// queue atomically. A crash must never leave a gap between the two queues.
export async function acknowledgeBibleNoteCreation(account: string, revision: string, note: BibleNote) {
  const db = await openDatabase()
  return new Promise<CreationConfirmation>((resolve, reject) => {
    const tx = db.transaction(['bible-note-creation', 'bible-note-edits', 'bible-note-library'], 'readwrite')
    const creations = tx.objectStore('bible-note-creation')
    const library = tx.objectStore('bible-note-library')
    const edits = tx.objectStore('bible-note-edits')
    const result: CreationConfirmation = { creation: {} }
    const request = creations.get(account)
    request.onsuccess = () => {
      const current: BibleNoteCreation = request.result ?? {}
      result.creation = current
      if (current.queued?.revision !== revision) return
      result.creation = { draft: current.draft, syncedId: note.id, followUpRevision: current.next?.revision }
      creations.put(result.creation, account)
      const snapshot = library.get(account)
      snapshot.onsuccess = () => {
        result.library = updateLibraryNote(snapshot.result ?? null, note.id, note)
        if (result.library) library.put(result.library, account)
      }
      const next = current.next
      if (!next) return
      const pending = edits.get(account)
      pending.onsuccess = () => {
        const all: BibleNoteEdits = pending.result ?? {}
        const existing = all[note.id]
        const queued = { ...next, id: note.id, session: next.revision }
        let updated: BibleNoteEdit
        if (!existing?.queued) {
          updated = { ...existing, base: note, queued }
        } else if (sameBibleNoteValues((existing.next ?? existing.queued).values, next.values)) {
          updated = existing
        } else {
          updated = {
            ...existing,
            needsAttention: true,
            competingSave: existing.competingSave ?? {
              token: crypto.randomUUID(),
              submission: { ...queued, base: note },
            },
          }
        }
        result.edits = { ...all, [note.id]: updated }
        edits.put(result.edits, account)
      }
    }
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(tx.error)
  })
}

// Atomically move a conflicting or deleted create into the guarded edit store
// so conflict resolution, follow-up saves, and drafts share one consistent path.
export async function transferBibleNoteCreationConflict(
  account: string,
  userId: string,
  revision: string,
  server: BibleNote | null,
): Promise<CreationConfirmation> {
  const db = await openDatabase()
  return new Promise<CreationConfirmation>((resolve, reject) => {
    const tx = db.transaction(['bible-note-creation', 'bible-note-edits', 'bible-note-library'], 'readwrite')
    const creations = tx.objectStore('bible-note-creation')
    const edits = tx.objectStore('bible-note-edits')
    const library = tx.objectStore('bible-note-library')
    const result: CreationConfirmation = { creation: {} }
    const request = creations.get(account)
    request.onsuccess = () => {
      const current: BibleNoteCreation = request.result ?? {}
      result.creation = current
      if (current.queued?.revision !== revision) return
      const queued = current.queued
      const id = server?.id ?? queued.id
      const base: BibleNote = server ?? {
        id,
        user_id: userId,
        title: queued.values.title,
        date: queued.values.date,
        content: queued.values.content,
        verse_refs: queued.values.verse_refs,
        created_at: '',
        updated_at: '',
      }
      const pending = edits.get(account)
      pending.onsuccess = () => {
        const all: BibleNoteEdits = pending.result ?? {}
        const existing = all[id]
        result.creation = { conflictId: id, draft: existing?.draft ? current.draft : undefined }
        creations.put(result.creation, account)
        result.edits = {
          ...all,
          [id]: mergeCreateConflict(existing, {
            base,
            queued: { ...queued, id, attempted: true, session: queued.revision, create: true },
            ...(current.next ? { next: { ...current.next, id, session: current.next.revision, base } } : {}),
            ...(current.draft ? { draft: current.draft, draftBase: base, draftSession: queued.revision } : {}),
            needsAttention: true,
            conflict: { token: crypto.randomUUID(), server },
          }),
        }
        edits.put(result.edits, account)
      }
      if (!server) return
      const snapshot = library.get(account)
      snapshot.onsuccess = () => {
        result.library = updateLibraryNote(snapshot.result ?? null, server.id, server)
        if (result.library) library.put(result.library, account)
      }
    }
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(tx.error)
  })
}

export async function acknowledgeBibleNoteEdit(
  account: string,
  id: string,
  revision: string,
  note: BibleNote,
): Promise<{ edits: BibleNoteEdits; library?: BibleNote[] | null }> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['bible-note-edits', 'bible-note-library'], 'readwrite')
    const edits = transaction.objectStore('bible-note-edits')
    const library = transaction.objectStore('bible-note-library')
    const result: { edits: BibleNoteEdits; library?: BibleNote[] | null } = { edits: {} }
    const request = edits.get(account)

    request.onsuccess = () => {
      const current: BibleNoteEdits = request.result ?? {}
      result.edits = confirmBibleNoteEdit(current, id, revision, note)
      if (result.edits === current) return

      const snapshot = library.get(account)
      snapshot.onsuccess = () => {
        result.library = updateLibraryNote(snapshot.result ?? null, id, note)
        library.put(result.library, account)
        edits.put(result.edits, account)
      }
    }
    transaction.oncomplete = () => resolve(result)
    transaction.onabort = () => reject(transaction.error)
  })
}

async function accessAccountStore<T>(
  name: string,
  account: string,
  initial: T,
  change?: (current: T) => T,
): Promise<T> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(name, change ? 'readwrite' : 'readonly')
    const store = transaction.objectStore(name)
    const request = store.get(account)
    let current: T
    request.onsuccess = () => {
      current = request.result ?? initial
      if (change) {
        const updated = change(current)
        if (updated !== current) store.put(updated, account)
        current = updated
      }
    }
    transaction.oncomplete = () => resolve(current)
    transaction.onabort = () => reject(transaction.error)
  })
}

export function accessOfflineCollection(
  account: string,
  collection: NoteCollection,
  change?: (current: OfflineCollection) => OfflineCollection,
) {
  return accessAccountStore('offline-collections', JSON.stringify([account, collection]), {
    library: null, records: {}, work: {},
  }, change)
}
