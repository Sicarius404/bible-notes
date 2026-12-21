'use client'

import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { createBibleNote, getBibleNote, getPocketBase } from '@bible-notes/pocketbase-client'
import { ClientResponseError } from 'pocketbase'
import { useSyncQueue } from '@/hooks/use-sync-queue'
import { useAuth } from './pocketbase-provider'
import type { BibleNote } from '@bible-notes/shared'
import { bibleNoteLibraryKey } from '@/hooks/use-bible-note-library'
import {
  accessBibleNoteCreation,
  acknowledgeBibleNoteCreation,
  transferBibleNoteCreationConflict,
  type BibleNoteCreation,
} from '@/lib/offline-bible-note-storage'
import { createBibleNoteId, syncBibleNoteCreate, type BibleNoteValues } from '@/lib/offline-bible-note-sync'

type BibleNoteSync = {
  creation: BibleNoteCreation | undefined
  storageError: boolean
  saveDraft: (values: BibleNoteValues) => Promise<void>
  submit: (values: BibleNoteValues) => Promise<void>
}

const BibleNoteSyncContext = createContext<BibleNoteSync | null>(null)

export function useBibleNoteSync() {
  return useContext(BibleNoteSyncContext)
}

export function BibleNoteSyncProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth()
  if (!user) return children

  return (
    <AccountBibleNoteSync key={user.id} userId={user.id}>
      {children}
    </AccountBibleNoteSync>
  )
}

function AccountBibleNoteSync({ children, userId }: { children: React.ReactNode; userId: string }) {
  const [creation, setCreation] = useState<BibleNoteCreation>()
  const [storageError, setStorageError] = useState(false)
  const [localWriteError, setLocalWriteError] = useState(false)
  const queryClient = useQueryClient()
  const account = JSON.stringify([getPocketBase().baseURL, userId])

  const accessCreation = useCallback(async (change?: (current: BibleNoteCreation) => BibleNoteCreation) => {
    try {
      const current = await accessBibleNoteCreation(account, change)
      setCreation(current)
      setStorageError(false)
      return current
    } catch {
      setStorageError(true)
    }
  }, [account])

  const sync = useCallback(async () => {
    const canSync = () => {
      const { authStore } = getPocketBase()
      return navigator.onLine && authStore.isValid && authStore.record?.id === userId
    }
    const requestOptions = () => {
      if (!canSync()) throw new ClientResponseError({ status: 0 })
      return { requestKey: null, signal: AbortSignal.timeout?.(10_000) }
    }

    const current = await accessCreation()
    if (!current?.queued || current.needsAttention || !canSync()) return

    const attempt = await accessCreation((latest) => {
      if (!latest.queued || latest.needsAttention || latest.queued.attempted) return latest
      return { ...latest, queued: { ...latest.queued, attempted: true } }
    })
    const queued = attempt?.queued
    if (!queued || attempt.needsAttention) return

    const result = await syncBibleNoteCreate<BibleNote>(queued, {
      create: (note) => createBibleNote(note, requestOptions()),
      get: (id) => getBibleNote(id, requestOptions()),
    })
    if (result.status === 'waiting') return

    if (result.status === 'synced') {
      try {
        const confirmed = await acknowledgeBibleNoteCreation(account, queued.revision, result.note)
        if (confirmed.edits) queryClient.setQueryData(['bible-note-edits', account], confirmed.edits)
        if (confirmed.library) queryClient.setQueryData(bibleNoteLibraryKey(account), confirmed.library)
        setCreation(confirmed.creation)
        setStorageError(false)
        void queryClient.invalidateQueries({ queryKey: ['bible-notes'] })
      } catch {
        setStorageError(true)
      }
      return
    }
    if (result.status === 'conflict' || result.status === 'deleted') {
      try {
        const server = result.status === 'conflict' ? result.server : null
        const transferred = await transferBibleNoteCreationConflict(account, userId, queued.revision, server)
        if (transferred.edits) queryClient.setQueryData(['bible-note-edits', account], transferred.edits)
        if (transferred.library) queryClient.setQueryData(bibleNoteLibraryKey(account), transferred.library)
        setCreation(transferred.creation)
        setStorageError(false)
        void queryClient.invalidateQueries({ queryKey: ['bible-notes'] })
      } catch {
        setStorageError(true)
      }
      return
    }
    await accessCreation((latest) => {
      if (latest.queued?.revision !== queued.revision) return latest
      if (result.status === 'rejected') {
        if (latest.next) {
          return { draft: latest.draft, queued: latest.next }
        }
        return { ...latest, queued: { ...latest.queued, attempted: false }, needsAttention: true }
      }
      return { ...latest, needsAttention: true }
    })
  }, [accessCreation, account, queryClient, userId])

  useEffect(() => {
    const refresh = () => { void accessCreation() }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [accessCreation])

  const pending = !creation?.needsAttention && creation?.queued
    ? [creation.queued.revision, creation.next?.revision].join(',') : undefined
  useSyncQueue(account, 'creates', pending, sync)

  const saveDraft = useCallback(async (values: BibleNoteValues) => {
    const current = await accessCreation((latest) => ({ ...latest, draft: values }))
    setLocalWriteError(!current)
  }, [accessCreation])

  const submit = useCallback(async (values: BibleNoteValues) => {
    const id = createBibleNoteId()
    const revision = crypto.randomUUID()
    const current = await accessCreation((latest) => {
      // An attempted create may already exist. Preserve its submitted version
      // for reconciliation before updating the same note.
      if (latest.queued?.attempted) {
        return { ...latest, draft: undefined, next: { id: latest.queued.id, revision, values } }
      }
      return { queued: { id: latest.queued?.id ?? id, revision, values } }
    })
    setLocalWriteError(!current)
  }, [accessCreation])

  return (
    <BibleNoteSyncContext.Provider value={{ creation, storageError: storageError || localWriteError, saveDraft, submit }}>
      {children}
    </BibleNoteSyncContext.Provider>
  )
}
