import type { BibleNoteSubmission, BibleNoteValues } from './offline-bible-note-sync'
import type { CollectionNote, NoteCollection, OfflineCollection } from './offline-collections'
import type { BibleNote } from '@bible-notes/shared'
import { bibleCreationSaveNeedsReview, bibleCreationWriteKey, confirmBibleNoteEdit, mergeCreateConflict, mergeQueuedSave, sameBibleNoteValues } from './bible-note-conflict'
import { libraryRecords, mergeLibraryDownload, updateLibraryNote, type LibrarySnapshot } from './offline-bible-note-library'

export type BibleNoteCreation = {
  writer?: string
  writerEpoch?: string
  draft?: BibleNoteValues
  queued?: BibleNoteSubmission & { attempted?: boolean }
  next?: BibleNoteSubmission
  syncedId?: string
  conflictId?: string
  followUpRevision?: string
  needsAttention?: boolean
}

let database: Promise<IDBDatabase> | undefined

type BibleStore = 'bible-note-creation' | 'bible-note-edits' | 'bible-note-library'
type StorageUpdate = { account: string; store: BibleStore }
let channel: BroadcastChannel | undefined
const events = new EventTarget()

function storageChannel() {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return
  if (!channel) {
    channel = new BroadcastChannel('bible-note-storage-v1')
    channel.onmessage = ({ data }: MessageEvent<StorageUpdate>) => {
      events.dispatchEvent(new CustomEvent('change', { detail: data }))
    }
  }
  return channel
}

function publish(account: string, store: BibleStore) {
  const detail = { account, store }
  events.dispatchEvent(new CustomEvent('change', { detail }))
  storageChannel()?.postMessage(detail)
}

export function subscribeBibleNoteStorage(account: string, store: BibleStore, listener: () => void) {
  storageChannel()
  const onChange = (event: Event) => {
    const detail = (event as CustomEvent<StorageUpdate>).detail
    if (detail?.account === account && detail.store === store) listener()
  }
  events.addEventListener('change', onChange)
  return () => events.removeEventListener('change', onChange)
}

function openDatabase() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('bible-notes-offline', 5)
    // Existing stores remain intact. New queue metadata must not share a
    // database with older bundles that reconstruct rows and drop it.
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error('Close older Bible Notes tabs, then reopen the app to update your local notes.'))
    }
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
      if (blocked) { db.close(); return }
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

const LEGACY_CREATION = 'legacy'
type BibleNoteCreations = Record<string, BibleNoteCreation>

function creationKey(account: string, creationId: string): IDBValidKey {
  return creationId === LEGACY_CREATION ? account : [account, creationId]
}

export async function listBibleNoteCreations(account: string): Promise<BibleNoteCreations> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('bible-note-creation', 'readonly')
    const store = tx.objectStore('bible-note-creation')
    const result: BibleNoteCreations = {}
    const legacy = store.get(account)
    legacy.onsuccess = () => {
      if (legacy.result) result[LEGACY_CREATION] = legacy.result
    }
    // These are composite keys, separate from the legacy account-string slot.
    const cursor = store.openCursor(IDBKeyRange.bound([account, ''], [account, []], false, true))
    cursor.onsuccess = () => {
      const entry = cursor.result
      if (!entry) return
      const [, id] = entry.key as [string, string]
      result[id] = entry.value
      entry.continue()
    }
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(tx.error)
  })
}

export function accessBibleNoteCreation(
  account: string,
  creationId: string,
  change?: (current: BibleNoteCreation) => BibleNoteCreation,
): Promise<BibleNoteCreation> {
  return accessAccountStore('bible-note-creation', creationKey(account, creationId), {}, change,
    () => publish(account, 'bible-note-creation'))
}

type LibraryMetadata = { next: number; applied: number; deleted: string[]; observedMissing?: string[] }
const initialLibraryMetadata = (): LibraryMetadata => ({ next: 0, applied: 0, deleted: [] })
const partialKey = (account: string) => ['partial', account]
const metadataKey = (account: string) => ['metadata', account]

function readStoredLibrary(store: IDBObjectStore, account: string, read: (snapshot: LibrarySnapshot, legacyPartial?: boolean) => void) {
  const primary = store.get(account)
  const partial = store.get(partialKey(account))
  const meta = store.get(metadataKey(account))
  meta.onsuccess = () => {
    const saved: LibrarySnapshot = primary.result ?? null
    const pending: BibleNote[] | undefined = partial.result
    if (!saved && pending === undefined) return read(null)
    const metadata: LibraryMetadata | undefined = meta.result
    const deleted = new Set([...(metadata?.deleted ?? []), ...(metadata?.observedMissing ?? [])])
    const records = new Map<string, BibleNote>()
    // While a previously loaded client is still running, it can write either
    // a complete array or the transitional {partial} value to the old key.
    // Retain confirmations from both places rather than letting either hide work.
    for (const note of [...libraryRecords(saved), ...(pending ?? [])]) {
      if (!deleted.has(note.id) && (records.get(note.id)?.updated_at ?? '') <= note.updated_at) records.set(note.id, note)
    }
    const notes = [...records.values()]
    read(Array.isArray(saved) ? notes : { partial: notes }, !!saved && !Array.isArray(saved))
  }
}

function writeStoredLibrary(store: IDBObjectStore, account: string, snapshot: LibrarySnapshot, verifiedComplete = false) {
  if (Array.isArray(snapshot)) {
    store.put(snapshot, account)
    if (verifiedComplete) store.delete(partialKey(account))
  } else {
    // New clients leave the legacy key in its original array-or-absent shape.
    store.delete(account)
    if (snapshot) store.put(snapshot.partial, partialKey(account))
    else store.delete(partialKey(account))
  }
}

export async function accessLibrarySnapshot(account: string, change?: (current: LibrarySnapshot) => LibrarySnapshot) {
  const db = await openDatabase()
  return new Promise<LibrarySnapshot>((resolve, reject) => {
    const transaction = db.transaction('bible-note-library', 'readwrite')
    const store = transaction.objectStore('bible-note-library')
    let result: LibrarySnapshot = null
    let changed = false
    readStoredLibrary(store, account, (current, legacyPartial) => {
      result = change ? change(current) : current
      changed = result !== current || !!legacyPartial
      if (changed) writeStoredLibrary(store, account, result)
    })
    transaction.oncomplete = () => {
      if (changed) publish(account, 'bible-note-library')
      resolve(result)
    }
    transaction.onabort = () => reject(transaction.error)
  })
}

export async function replaceOfflineAccount(account: string, notes: BibleNote[],
  collections: [NoteCollection, CollectionNote[]][]) {
  const db = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['bible-note-creation', 'bible-note-edits', 'bible-note-library', 'offline-collections'], 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    const creations = tx.objectStore('bible-note-creation')
    creations.delete(account)
    creations.delete(IDBKeyRange.bound([account, ''], [account, []], false, true))
    tx.objectStore('bible-note-edits').delete(account)
    const library = tx.objectStore('bible-note-library')
    library.delete(metadataKey(account))
    writeStoredLibrary(library, account, notes, true)
    for (const [name, items] of collections) {
      tx.objectStore('offline-collections').put({
        library: items, records: {}, work: {}, lastDownloadAt: Date.now(),
      }, JSON.stringify([account, name]))
    }
  })
}

export async function beginBibleNoteDownload(account: string) {
  const db = await openDatabase()
  return new Promise<{ generation: number; snapshot: LibrarySnapshot }>((resolve, reject) => {
    const transaction = db.transaction('bible-note-library', 'readwrite')
    const store = transaction.objectStore('bible-note-library')
    const request = store.get(metadataKey(account))
    let generation = 0
    let snapshot: LibrarySnapshot = null
    request.onsuccess = () => {
      const metadata: LibraryMetadata = request.result ?? initialLibraryMetadata()
      generation = metadata.next + 1
      store.put({ ...metadata, next: generation }, metadataKey(account))
    }
    readStoredLibrary(store, account, (current) => { snapshot = current })
    transaction.oncomplete = () => resolve({ generation, snapshot })
    transaction.onabort = () => reject(transaction.error)
  })
}

export async function completeBibleNoteDownload(account: string, start: Awaited<ReturnType<typeof beginBibleNoteDownload>>,
  notes: BibleNote[], canCommit: () => boolean) {
  const db = await openDatabase()
  return new Promise<LibrarySnapshot>((resolve, reject) => {
    const transaction = db.transaction('bible-note-library', 'readwrite')
    const store = transaction.objectStore('bible-note-library')
    const request = store.get(metadataKey(account))
    let result: LibrarySnapshot = null
    let changed = false
    readStoredLibrary(store, account, (current) => {
      const metadata: LibraryMetadata = request.result ?? initialLibraryMetadata()
      result = current
      if (!canCommit() || start.generation <= metadata.applied) return
      const deleted = new Set(metadata.deleted)
      const before = libraryRecords(start.snapshot)
      result = mergeLibraryDownload(before, libraryRecords(current),
        notes.filter((note) => !deleted.has(note.id)))
      const retained = new Set(result.map((note) => note.id))
      // An omitted row may have moved between pages during pagination. Keep
      // it out of late ACKs, but let a later verified response restore it.
      const observedMissing = new Set((metadata.observedMissing ?? []).filter((id) => !retained.has(id)))
      for (const note of before) if (!retained.has(note.id) && !deleted.has(note.id)) observedMissing.add(note.id)
      writeStoredLibrary(store, account, result, true)
      store.put({ ...metadata, applied: start.generation, observedMissing: [...observedMissing] }, metadataKey(account))
      changed = true
    })
    transaction.oncomplete = () => {
      if (changed) publish(account, 'bible-note-library')
      resolve(result)
    }
    transaction.onabort = () => reject(transaction.error)
  })
}

function updateStoredLibrary(store: IDBObjectStore, account: string, id: string, note: BibleNote | null,
  result: { library?: LibrarySnapshot }) {
  const request = store.get(metadataKey(account))
  const partial = store.get(partialKey(account))
  readStoredLibrary(store, account, (snapshot) => {
    const metadata: LibraryMetadata = request.result ?? initialLibraryMetadata()
    if (note && (metadata.deleted.includes(note.id) || metadata.observedMissing?.includes(note.id))) return
    if (!note && !metadata.deleted.includes(id)) {
      store.put({ ...metadata, deleted: [...metadata.deleted, id] }, metadataKey(account))
    }
    result.library = updateLibraryNote(snapshot, id, note)
    writeStoredLibrary(store, account, result.library)
    if (Array.isArray(result.library)) {
      // Protect newer acknowledged records from old tabs replacing the legacy
      // complete array. A later verified full refresh can retire this overlay.
      const overlay = updateLibraryNote({ partial: partial.result ?? [] }, id, note)
      store.put(libraryRecords(overlay), partialKey(account))
    }
  })
}

export async function rememberBibleNoteInLibrary(account: string, id: string, note: BibleNote | null) {
  const db = await openDatabase()
  return new Promise<{ library?: LibrarySnapshot }>((resolve, reject) => {
    const tx = db.transaction('bible-note-library', 'readwrite')
    const result: { library?: LibrarySnapshot } = {}
    updateStoredLibrary(tx.objectStore('bible-note-library'), account, id, note, result)
    tx.oncomplete = () => {
      if (result.library !== undefined) publish(account, 'bible-note-library')
      resolve(result)
    }
    tx.onabort = () => reject(tx.error)
  })
}

export type BibleNoteEdit = {
  base: BibleNote
  draft?: BibleNoteValues
  draftBase?: BibleNote
  draftSession?: string
  otherDrafts?: Record<string, { values: BibleNoteValues; base: BibleNote }>
  queued?: BibleNoteSubmission & { attempted?: boolean; session: string; create?: boolean }
  next?: BibleNoteSubmission & { session: string; base: BibleNote }
  needsAttention?: boolean
  conflict?: { token: string; server: BibleNote | null; missing?: boolean }
  competingSave?: {
    token: string
    submission: BibleNoteSubmission & { session: string; base: BibleNote }
    additional?: Array<BibleNoteSubmission & { session: string; base: BibleNote }>
  }
  originalDeleted?: boolean
  originalMissing?: boolean
  replacementId?: string
  syncedSession?: string
}

export type BibleNoteEdits = Record<string, BibleNoteEdit>

export function accessBibleNoteEdits(account: string, change?: (current: BibleNoteEdits) => BibleNoteEdits) {
  return accessAccountStore('bible-note-edits', account, {}, change, () => publish(account, 'bible-note-edits'))
}

export async function recordBibleNoteDeletion(account: string, id: string) {
  const db = await openDatabase()
  return new Promise<{ library?: LibrarySnapshot; edits?: BibleNoteEdits }>((resolve, reject) => {
    const tx = db.transaction(['bible-note-edits', 'bible-note-library'], 'readwrite')
    const result: { library?: LibrarySnapshot; edits?: BibleNoteEdits } = {}
    const edits = tx.objectStore('bible-note-edits')
    updateStoredLibrary(tx.objectStore('bible-note-library'), account, id, null, result)
    const request = edits.get(account)
    request.onsuccess = () => {
      const current: BibleNoteEdits = request.result ?? {}
      const edit = current[id]
      if (!edit) return
      const next = edit.queued || edit.competingSave
        ? { ...edit, needsAttention: true, conflict: { token: crypto.randomUUID(), server: null } }
        : { ...edit, originalDeleted: true }
      result.edits = { ...current, [id]: next }
      edits.put(result.edits, account)
    }
    tx.oncomplete = () => {
      publish(account, 'bible-note-library')
      if (result.edits) publish(account, 'bible-note-edits')
      resolve(result)
    }
    tx.onabort = () => reject(tx.error)
  })
}

type CreationConfirmation = { creation: BibleNoteCreation; edits?: BibleNoteEdits; library?: LibrarySnapshot }

// A second tab may have handed the create to the edit queue while this
// editor was open. Check both stores before accepting a new submission.
export async function writeCreationForm(
  account: string, creationId: string, writer: string, reviewedEpoch: string | undefined,
  values: BibleNoteValues, reviewedId: string | undefined, submission?: BibleNoteSubmission,
  reviewedSaveState?: string,
) {
  const db = await openDatabase()
  return new Promise<CreationConfirmation & { accepted: boolean; creationId: string; forked: boolean }>((resolve, reject) => {
    const tx = db.transaction(['bible-note-creation', 'bible-note-edits'], 'readwrite')
    const creations = tx.objectStore('bible-note-creation')
    const edits = tx.objectStore('bible-note-edits')
    const result: CreationConfirmation & { accepted: boolean; creationId: string; forked: boolean } = {
      creation: {}, accepted: false, creationId, forked: false,
    }
    const key = creationKey(account, creationId)
    const request = creations.get(key)
    request.onsuccess = () => {
      const current: BibleNoteCreation = request.result ?? {}
      const stamp = { writer, writerEpoch: crypto.randomUUID() }
      const writeKey = bibleCreationWriteKey(creationId, writer, reviewedEpoch, current)
      const staleSave = submission && bibleCreationSaveNeedsReview(reviewedSaveState, current)
      const destination = staleSave && writeKey === creationId ? crypto.randomUUID() : writeKey
      if (destination !== creationId) {
        result.creationId = destination
        result.forked = true
        // A stale Save cannot publish a duplicate or replace the other tab's
        // queued create. Retain exactly what was typed for an explicit retry.
        result.creation = { ...stamp, draft: values }
        creations.put(result.creation, creationKey(account, destination))
        result.accepted = !submission
        return
      }
      const save = () => {
        const queued = current.queued
        const submitted = current.next ?? queued
        const matches = submitted && sameBibleNoteValues(submitted.values, values)
        result.creation = { ...(!submission ? { ...current, draft: matches ? current.draft : values }
          : queued?.attempted ? { ...current, draft: undefined, next: { ...submission, id: queued.id } }
            : { queued: { ...submission, id: queued?.id ?? submission.id } }), ...stamp }
        creations.put(result.creation, key)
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
          result.creation = { ...current, ...stamp, draft: values }
          creations.put(result.creation, key)
        }
        result.accepted = !submission
      }
    }
    tx.oncomplete = () => {
      publish(account, 'bible-note-creation')
      if (result.edits) publish(account, 'bible-note-edits')
      if (result.library !== undefined) publish(account, 'bible-note-library')
      resolve(result)
    }
    tx.onabort = () => reject(tx.error)
  })
}

// Commit the confirmed note and hand any subsequent Save to the guarded edit
// queue atomically. A crash must never leave a gap between the two queues.
export async function acknowledgeBibleNoteCreation(account: string, creationId: string, revision: string, note: BibleNote) {
  const db = await openDatabase()
  return new Promise<CreationConfirmation>((resolve, reject) => {
    const tx = db.transaction(['bible-note-creation', 'bible-note-edits', 'bible-note-library'], 'readwrite')
    const creations = tx.objectStore('bible-note-creation')
    const library = tx.objectStore('bible-note-library')
    const edits = tx.objectStore('bible-note-edits')
    const result: CreationConfirmation = { creation: {} }
    const key = creationKey(account, creationId)
    const request = creations.get(key)
    request.onsuccess = () => {
      const current: BibleNoteCreation = request.result ?? {}
      result.creation = current
      if (current.queued?.revision !== revision) return
      result.creation = { writer: current.writer, writerEpoch: current.writerEpoch,
        draft: current.draft, syncedId: note.id, followUpRevision: current.next?.revision }
      creations.put(result.creation, key)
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
    tx.oncomplete = () => {
      publish(account, 'bible-note-creation')
      if (result.edits) publish(account, 'bible-note-edits')
      if (result.library !== undefined) publish(account, 'bible-note-library')
      resolve(result)
    }
    tx.onabort = () => reject(tx.error)
  })
}

// Atomically move a conflicting or deleted create into the guarded edit store
// so conflict resolution, follow-up saves, and drafts share one consistent path.
export async function transferBibleNoteCreationConflict(
  account: string,
  creationId: string,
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
    const key = creationKey(account, creationId)
    const request = creations.get(key)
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
        result.creation = { writer: current.writer, writerEpoch: current.writerEpoch,
          conflictId: id, draft: existing?.draft ? current.draft : undefined }
        creations.put(result.creation, key)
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
    tx.oncomplete = () => {
      publish(account, 'bible-note-creation')
      if (result.edits) publish(account, 'bible-note-edits')
      if (result.library !== undefined) publish(account, 'bible-note-library')
      resolve(result)
    }
    tx.onabort = () => reject(tx.error)
  })
}

export async function acknowledgeBibleNoteEdit(
  account: string,
  id: string,
  revision: string,
  note: BibleNote,
): Promise<{ edits: BibleNoteEdits; library?: LibrarySnapshot }> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['bible-note-edits', 'bible-note-library'], 'readwrite')
    const edits = transaction.objectStore('bible-note-edits')
    const library = transaction.objectStore('bible-note-library')
    const result: { edits: BibleNoteEdits; library?: LibrarySnapshot } = { edits: {} }
    const request = edits.get(account)
    let changed = false

    request.onsuccess = () => {
      const current: BibleNoteEdits = request.result ?? {}
      result.edits = confirmBibleNoteEdit(current, id, revision, note)
      if (result.edits === current) return
      changed = true

      const previousId = current[id]?.originalMissing ? note.id : id
      updateStoredLibrary(library, account, previousId, note, result)
      edits.put(result.edits, account)
    }
    transaction.oncomplete = () => {
      if (changed) publish(account, 'bible-note-edits')
      if (result.library !== undefined) publish(account, 'bible-note-library')
      resolve(result)
    }
    transaction.onabort = () => reject(transaction.error)
  })
}

async function accessAccountStore<T>(
  name: string,
  key: IDBValidKey,
  initial: T,
  change?: (current: T) => T,
  report?: () => void,
): Promise<T> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(name, change ? 'readwrite' : 'readonly')
    const store = transaction.objectStore(name)
    const request = store.get(key)
    let current: T
    let changed = false
    request.onsuccess = () => {
      current = request.result ?? initial
      if (change) {
        const updated = change(current)
        changed = updated !== current
        if (changed) store.put(updated, key)
        current = updated
      }
    }
    transaction.oncomplete = () => {
      if (changed) report?.()
      resolve(current)
    }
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
