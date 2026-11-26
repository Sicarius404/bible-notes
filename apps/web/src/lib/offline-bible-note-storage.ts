import type { BibleNoteSubmission, BibleNoteValues } from './offline-bible-note-sync'

export type BibleNoteCreation = {
  draft?: BibleNoteValues
  queued?: BibleNoteSubmission & { attempted?: boolean }
  syncedId?: string
  needsAttention?: boolean
}

let database: Promise<IDBDatabase> | undefined

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('bible-notes-offline', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('bible-note-creation')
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
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('bible-note-creation', change ? 'readwrite' : 'readonly')
    const store = transaction.objectStore('bible-note-creation')
    const request = store.get(account)
    let current: BibleNoteCreation
    request.onsuccess = () => {
      current = request.result ?? {}
      if (change) {
        current = change(current)
        store.put(current, account)
      }
    }
    transaction.oncomplete = () => resolve(current)
    transaction.onabort = () => reject(transaction.error)
  })
}
