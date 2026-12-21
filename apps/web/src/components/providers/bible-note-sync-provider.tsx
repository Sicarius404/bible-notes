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
  writeCreationForm,
  acknowledgeBibleNoteCreation,
  transferBibleNoteCreationConflict,
  type BibleNoteCreation,
} from '@/lib/offline-bible-note-storage'
import { createBibleNoteId, syncBibleNoteCreate, type BibleNoteValues } from '@/lib/offline-bible-note-sync'

type BibleNoteSync = {
  creation: BibleNoteCreation | undefined
  storageError: boolean
  saveDraft: (values: BibleNoteValues) => Promise<boolean>
  submit: (values: BibleNoteValues) => Promise<boolean>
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
    ? [creation.queued.revision, creation.next?.revision] : []
  useSyncQueue(account, 'creates', pending, sync)

  const reviewedId = creation?.conflictId
  const write = useCallback(async (values: BibleNoteValues, submit: boolean) => {
    try {
      const result = await writeCreationForm(account, values, reviewedId,
        submit ? { id: createBibleNoteId(), revision: crypto.randomUUID(), values } : undefined)
      if (result.edits) queryClient.setQueryData(['bible-note-edits', account], result.edits)
      setCreation(result.creation)
      setLocalWriteError(false)
      return result.accepted
    } catch {
      setLocalWriteError(true)
      return false
    }
  }, [account, queryClient, reviewedId])

  const saveDraft = useCallback((values: BibleNoteValues) => write(values, false), [write])
  const submit = useCallback((values: BibleNoteValues) => write(values, true), [write])

  return (
    <BibleNoteSyncContext.Provider value={{ creation, storageError: storageError || localWriteError, saveDraft, submit }}>
      {children}
    </BibleNoteSyncContext.Provider>
  )
}
