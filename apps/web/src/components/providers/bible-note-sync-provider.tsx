'use client'

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { createBibleNote, getBibleNote, getPocketBase } from '@bible-notes/pocketbase-client'
import { ClientResponseError } from 'pocketbase'
import { useAuth } from './pocketbase-provider'
import { accessBibleNoteCreation, type BibleNoteCreation } from '@/lib/offline-bible-note-storage'
import { syncBibleNoteCreate, type BibleNoteValues } from '@/lib/offline-bible-note-sync'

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
  const syncInProgress = useRef(false)
  const syncRequested = useRef(false)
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
    syncRequested.current = true
    if (syncInProgress.current) return
    syncInProgress.current = true
    const canSync = () => {
      const { authStore } = getPocketBase()
      return navigator.onLine && authStore.isValid && authStore.record?.id === userId
    }
    const requestOptions = () => {
      if (!canSync()) throw new ClientResponseError({ status: 0 })
      return { requestKey: null, signal: AbortSignal.timeout?.(10_000) }
    }

    const syncLatest = async () => {
      const current = await accessCreation()
      if (!current?.queued || current.needsAttention || !canSync()) return

      const attempt = await accessCreation((latest) => {
        if (!latest.queued || latest.needsAttention) return latest
        return { ...latest, queued: { ...latest.queued, attempted: true } }
      })
      const queued = attempt?.queued
      if (!queued || attempt.needsAttention) return

      const result = await syncBibleNoteCreate(queued, {
        create: (note) => createBibleNote(note, requestOptions()),
        get: (id) => getBibleNote(id, requestOptions()),
      })
      if (result === 'waiting') return

      await accessCreation((latest) => {
        if (latest.queued?.revision !== queued.revision) return latest
        if (result === 'rejected') {
          return { ...latest, queued: { ...latest.queued, attempted: false }, needsAttention: true }
        }
        if (result === 'needsAttention') return { ...latest, needsAttention: true }
        return { draft: latest.draft, syncedId: queued.id }
      })
      if (result === 'synced' && getPocketBase().authStore.record?.id === userId) {
        void queryClient.invalidateQueries({ queryKey: ['bible-notes'] })
      }
    }

    try {
      while (syncRequested.current) {
        syncRequested.current = false
        await syncLatest()
      }
    } finally {
      syncInProgress.current = false
    }
  }, [accessCreation, queryClient, userId])

  useEffect(() => {
    void sync()
    const resume = () => { void sync() }
    window.addEventListener('online', resume)
    window.addEventListener('focus', resume)
    return () => {
      window.removeEventListener('online', resume)
      window.removeEventListener('focus', resume)
    }
  }, [sync])

  const waiting = !!creation?.queued && !creation.needsAttention
  useEffect(() => {
    if (!waiting) return
    // PocketBase can recover without any change to the device's network status.
    const retry = window.setInterval(() => { void sync() }, 10_000)
    return () => window.clearInterval(retry)
  }, [sync, waiting])

  const saveDraft = useCallback(async (values: BibleNoteValues) => {
    const current = await accessCreation((latest) => ({ ...latest, draft: values }))
    setLocalWriteError(!current)
  }, [accessCreation])

  const submit = useCallback(async (values: BibleNoteValues) => {
    // PocketBase's primary key accepts 15 lowercase alphanumeric characters.
    const id = Array.from(crypto.getRandomValues(new Uint8Array(15)), (byte) =>
      (byte % 36).toString(36),
    ).join('')
    const revision = crypto.randomUUID()
    const current = await accessCreation((latest) => {
      // An attempted create may already exist. Preserve its submitted version
      // for reconciliation and keep any later changes in the local draft.
      if (latest.queued?.attempted) return { ...latest, draft: values }
      return { queued: { id: latest.queued?.id ?? id, revision, values } }
    })
    setLocalWriteError(!current)
    if (current) void sync()
  }, [accessCreation, sync])

  return (
    <BibleNoteSyncContext.Provider value={{ creation, storageError: storageError || localWriteError, saveDraft, submit }}>
      {children}
    </BibleNoteSyncContext.Provider>
  )
}
