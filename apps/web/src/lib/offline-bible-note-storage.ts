import type { BibleNoteSubmission, BibleNoteValues } from './offline-bible-note-sync'
import type { BibleNote } from '@bible-notes/shared'

export type BibleNoteCreation = {
  draft?: BibleNoteValues
  queued?: BibleNoteSubmission & { attempted?: boolean }
  syncedId?: string
  needsAttention?: boolean
}

let database: Promise<IDBDatabase> | undefined

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('bible-notes-offline', 2)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('bible-note-creation')) db.createObjectStore('bible-note-creation')
      db.createObjectStore('bible-note-library')
      db.createObjectStore('bible-note-edits')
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
  queued?: BibleNoteSubmission & { attempted?: boolean; session: string }
  needsAttention?: boolean
  syncedSession?: string
}

export type BibleNoteEdits = Record<string, BibleNoteEdit>

export function accessBibleNoteEdits(account: string, change?: (current: BibleNoteEdits) => BibleNoteEdits) {
  return accessAccountStore('bible-note-edits', account, {}, change)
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
