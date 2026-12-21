import type { BibleNoteSubmission, BibleNoteValues } from './offline-bible-note-sync'
import type { NoteCollection, OfflineCollection } from './offline-collections'
import type { BibleNote } from '@bible-notes/shared'
import { confirmBibleNoteEdit, mergeCreateConflict, mergeQueuedSave } from './bible-note-conflict'
import { updateLibraryNote, type LibrarySnapshot } from './offline-bible-note-library'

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

export function accessLibrarySnapshot(account: string, change?: (current: LibrarySnapshot) => LibrarySnapshot) {
  return accessAccountStore<LibrarySnapshot>('bible-note-library', account, null, change)
}

export async function accessBibleNoteLibrary(account: string, change?: (current: LibrarySnapshot) => LibrarySnapshot) {
  const snapshot = await accessLibrarySnapshot(account, change)
  return Array.isArray(snapshot) ? snapshot : null
}

function updateStoredLibrary(store: IDBObjectStore, account: string, id: string, note: BibleNote,
  result: { library?: BibleNote[] | null }) {
  const snapshot = store.get(account)
  snapshot.onsuccess = () => {
    const updated = updateLibraryNote(snapshot.result ?? null, id, note)
    store.put(updated, account)
    result.library = Array.isArray(updated) ? updated : null
  }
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
    additional?: Array<BibleNoteSubmission & { session: string; base: BibleNote }>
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

// A second tab may have handed the create to the edit queue while this
// editor was open. Check both stores before accepting a new submission.
export async function writeCreationForm(
  account: string, values: BibleNoteValues, reviewedId: string | undefined, submission?: BibleNoteSubmission,
) {
  const db = await openDatabase()
  return new Promise<CreationConfirmation & { accepted: boolean }>((resolve, reject) => {
    const tx = db.transaction(['bible-note-creation', 'bible-note-edits'], 'readwrite')
    const creations = tx.objectStore('bible-note-creation')
    const edits = tx.objectStore('bible-note-edits')
    const result: CreationConfirmation & { accepted: boolean } = { creation: {}, accepted: false }
    const request = creations.get(account)
    request.onsuccess = () => {
      const current: BibleNoteCreation = request.result ?? {}
      const save = () => {
        const queued = current.queued
        result.creation = !submission ? { ...current, draft: values }
          : queued?.attempted ? { ...current, draft: undefined, next: { ...submission, id: queued.id } }
            : { queued: { ...submission, id: queued?.id ?? submission.id } }
        creations.put(result.creation, account)
        result.accepted = true
      }
      const id = current.conflictId
      if (!id) return save()
      const pending = edits.get(account)
      pending.onsuccess = () => {
        const all: BibleNoteEdits = pending.result ?? {}
        const edit = all[id]
        result.creation = current
        result.edits = all
        if (id === reviewedId && edit && !edit.conflict && !edit.competingSave) return save()
        // Never silently create a duplicate from a stale form. Retain its
        // text as a local draft, leaving both queued versions untouched.
        if (edit && !current.draft && !edit.draft) {
          result.edits = { ...all, [id]: { ...edit, draft: values, draftBase: edit.base } }
          edits.put(result.edits, account)
        } else {
          result.creation = { ...current, draft: values }
          creations.put(result.creation, account)
        }
        result.accepted = !submission
      }
    }
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(tx.error)
  })
}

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
      updateStoredLibrary(library, account, note.id, note, result)
      const next = current.next
      if (!next) return
      const pending = edits.get(account)
      pending.onsuccess = () => {
        const all: BibleNoteEdits = pending.result ?? {}
        const updated = mergeQueuedSave(all[note.id], {
          ...next, id: note.id, session: next.revision, base: note,
        })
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
      updateStoredLibrary(library, account, server.id, server, result)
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

      updateStoredLibrary(library, account, id, note, result)
      edits.put(result.edits, account)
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
