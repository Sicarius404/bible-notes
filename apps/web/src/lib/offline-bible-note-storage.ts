import type { BibleNoteSubmission, BibleNoteValues } from './offline-bible-note-sync'
import type { NoteCollection, OfflineCollection } from './offline-collections'
import type { BibleNote } from '@bible-notes/shared'
import { confirmBibleNoteEdit } from './bible-note-conflict'
import { updateLibraryNote } from './offline-bible-note-library'

export type BibleNoteCreation = {
  draft?: BibleNoteValues
  queued?: BibleNoteSubmission & { attempted?: boolean }
  syncedId?: string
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
  needsAttention?: boolean
  conflict?: { token: string; server: BibleNote | null }
  originalDeleted?: boolean
  replacementId?: string
  syncedSession?: string
}

export type BibleNoteEdits = Record<string, BibleNoteEdit>

export function accessBibleNoteEdits(account: string, change?: (current: BibleNoteEdits) => BibleNoteEdits) {
  return accessAccountStore('bible-note-edits', account, {}, change)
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
        current = change(current)
        store.put(current, account)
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
