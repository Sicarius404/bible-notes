'use client'

import { withRequestTimeout } from '@/lib/request-timeout'

import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { getPocketBase } from '@bible-notes/pocketbase-client'
import { ClientResponseError } from 'pocketbase'
import { useSyncQueue } from '@/hooks/use-sync-queue'
import { useAuth } from './pocketbase-provider'
import type { BibleNote } from '@bible-notes/shared'
import { bibleNoteLibraryKey } from '@/hooks/use-bible-note-library'
import {
  accessBibleNoteCreation,
  listBibleNoteCreations,
  subscribeBibleNoteStorage,
  writeCreationForm,
  acknowledgeBibleNoteCreation,
  transferBibleNoteCreationConflict,
  type BibleNoteCreation,
} from '@/lib/offline-bible-note-storage'
import { bibleNoteCreateTransport, createBibleNoteId, syncBibleNoteCreate, type BibleNoteValues } from '@/lib/offline-bible-note-sync'

type BibleNoteSync = {
  creations: Record<string, BibleNoteCreation> | undefined
  storageError: boolean
  write: (creationId: string, writer: string, reviewedEpoch: string | undefined, values: BibleNoteValues,
    submit: boolean, reviewedId?: string, reviewedSaveState?: string) =>
    Promise<{ accepted: boolean; creationId: string; forked: boolean; creation: BibleNoteCreation } | undefined>
}

const BibleNoteSyncContext = createContext<BibleNoteSync | null>(null)

export function useBibleNoteSync() {
  return useContext(BibleNoteSyncContext)
}

export function BibleNoteSyncProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth()
  if (!user) return children
  return <AccountBibleNoteSync key={user.id} userId={user.id}>{children}</AccountBibleNoteSync>
}

function AccountBibleNoteSync({ children, userId }: { children: React.ReactNode; userId: string }) {
  const [creations, setCreations] = useState<BibleNoteSync['creations']>()
  const [storageError, setStorageError] = useState(false)
  const [localWriteError, setLocalWriteError] = useState(false)
  const queryClient = useQueryClient()
  const account = JSON.stringify([getPocketBase().baseURL, userId])

  const accessCreations = useCallback(async () => {
    try {
      const current = await listBibleNoteCreations(account)
      setCreations(current)
      setStorageError(false)
      return current
    } catch {
      setStorageError(true)
    }
  }, [account])

  const sync = useCallback(async () => {
    const pb = getPocketBase()
    const canSync = () => navigator.onLine && pb.authStore.isValid &&
      JSON.stringify([pb.baseURL, pb.authStore.record?.id]) === account
    const current = await accessCreations()
    if (!current || !canSync()) return

    for (const [creationId, entry] of Object.entries(current)) {
      if (!canSync()) break
      if (!entry.queued || entry.needsAttention) continue
      try {
        const attempt = await accessBibleNoteCreation(account, creationId, (latest) => {
          if (!latest.queued || latest.needsAttention || latest.queued.attempted) return latest
          return { ...latest, queued: { ...latest.queued, attempted: true } }
        })
        const queued = attempt.queued
        if (!queued || attempt.needsAttention || !canSync()) continue
        const transport = bibleNoteCreateTransport<BibleNote>({
          send: (path, options) => {
            if (!canSync()) throw new ClientResponseError({ status: 0 })
            return withRequestTimeout(undefined, 10_000, signal => pb.send(path, { ...options, signal }))
          },
        })
        const result = await syncBibleNoteCreate<BibleNote>(queued, transport)
        if (result.status === 'waiting') continue

        if (result.status === 'synced' || result.status === 'conflict' || result.status === 'deleted') {
          const confirmed = result.status === 'synced'
            ? await acknowledgeBibleNoteCreation(account, creationId, queued.revision, result.note)
            : await transferBibleNoteCreationConflict(account, creationId, userId, queued.revision,
              result.status === 'conflict' ? result.server : null)
          if (confirmed.edits) queryClient.setQueryData(['bible-note-edits', account], confirmed.edits)
          if (confirmed.library !== undefined) queryClient.setQueryData(bibleNoteLibraryKey(account), confirmed.library)
          void queryClient.invalidateQueries({ queryKey: ['bible-notes', account] })
        } else {
          await accessBibleNoteCreation(account, creationId, (latest) => {
            if (latest.queued?.revision !== queued.revision) return latest
            if (result.status === 'rejected') {
              if (latest.next) return { ...latest, queued: latest.next, next: undefined }
              return { ...latest, queued: { ...latest.queued, attempted: false }, needsAttention: true }
            }
            return { ...latest, needsAttention: true }
          })
        }
      } catch {
        setStorageError(true)
      }
    }
  }, [accessCreations, account, queryClient, userId])

  useEffect(() => {
    const refresh = () => { void accessCreations() }
    const unsubscribe = subscribeBibleNoteStorage(account, 'bible-note-creation', refresh)
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      unsubscribe()
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [account, accessCreations])

  const pending = Object.values(creations ?? {}).flatMap((entry) => !entry.needsAttention && entry.queued
    ? [entry.queued.revision, entry.next?.revision] : [])
  useSyncQueue(account, 'creates', pending, sync)

  const write = useCallback(async (creationId: string, writer: string, reviewedEpoch: string | undefined,
    values: BibleNoteValues, submit: boolean, reviewedId?: string, reviewedSaveState?: string) => {
    try {
      const result = await writeCreationForm(account, creationId, writer, reviewedEpoch, values, reviewedId,
        submit ? { id: createBibleNoteId(), revision: crypto.randomUUID(), values } : undefined, reviewedSaveState)
      if (result.edits) queryClient.setQueryData(['bible-note-edits', account], result.edits)
      setCreations((previous) => ({ ...previous, [result.creationId]: result.creation }))
      setLocalWriteError(false)
      return result
    } catch {
      setLocalWriteError(true)
      return undefined
    }
  }, [account, queryClient])

  return (
    <BibleNoteSyncContext.Provider value={{ creations, storageError: storageError || localWriteError, write }}>
      {children}
    </BibleNoteSyncContext.Provider>
  )
}
