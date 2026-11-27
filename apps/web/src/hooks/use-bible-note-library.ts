'use client'

import { useEffect, useSyncExternalStore } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { downloadBibleNotes, getPocketBase } from '@bible-notes/pocketbase-client'
import type { BibleNote } from '@bible-notes/shared'
import { useAuth } from '@/components/providers/pocketbase-provider'
import { prepareBibleNoteShell } from '@/lib/bible-note-shell'
import { accessBibleNoteLibrary } from '@/lib/offline-bible-note-storage'

function subscribeOnline(onChange: () => void) {
  window.addEventListener('online', onChange)
  window.addEventListener('offline', onChange)
  return () => {
    window.removeEventListener('online', onChange)
    window.removeEventListener('offline', onChange)
  }
}

export function useOnline() {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true)
}

export function useBibleNoteAccount() {
  const { user } = useAuth()
  return user ? JSON.stringify([getPocketBase().baseURL, user.id]) : ''
}

export function bibleNoteLibraryKey(account: string) {
  return ['offline-bible-note-library', account]
}

const shellKey = ['bible-note-shell']

export function useBibleNoteLibrary(): { notes: BibleNote[] | null; loading: boolean; ready: boolean; failed: boolean } {
  const { user } = useAuth()
  const account = useBibleNoteAccount()
  const online = useOnline()
  const client = useQueryClient()

  const local = useQuery({
    queryKey: bibleNoteLibraryKey(account),
    queryFn: () => accessBibleNoteLibrary(account),
    enabled: !!account,
    networkMode: 'always',
    staleTime: Infinity,
  })
  const download = useQuery({
    queryKey: ['bible-notes', 'download', account],
    queryFn: async ({ signal }) => {
      const token = getPocketBase().authStore.token
      const notes = await downloadBibleNotes({ requestKey: null, signal, headers: { Authorization: token } })
      if (getPocketBase().authStore.record?.id !== user?.id || notes.some((note) => note.user_id !== user?.id)) {
        throw new Error('The Bible Notes account changed during the download.')
      }
      const snapshot = await accessBibleNoteLibrary(account, (current) => {
        const existing = new Map(current?.map((note) => [note.id, note]))
        return notes.map((note) => {
          const local = existing.get(note.id)
          return local && local.updated_at > note.updated_at ? local : note
        })
      })
      client.setQueryData(bibleNoteLibraryKey(account), snapshot)
      return true
    },
    enabled: !!account && online && getPocketBase().authStore.isValid,
    refetchOnReconnect: 'always',
    refetchOnWindowFocus: true,
  })
  const shell = useQuery({
    queryKey: shellKey,
    queryFn: prepareBibleNoteShell,
    enabled: !!account,
    networkMode: 'always',
    staleTime: Infinity,
  })

  return {
    notes: local.data ?? null,
    loading: !!account && local.isPending,
    ready: !!account && Array.isArray(local.data) && shell.data === true,
    failed: local.isError || (!local.data && download.isError) || shell.isError,
  }
}

export function usePrepareBibleNoteLibrary() {
  useBibleNoteLibrary()
  const client = useQueryClient()
  useEffect(() => {
    const prepare = () => { void client.invalidateQueries({ queryKey: shellKey }) }
    window.addEventListener('online', prepare)
    navigator.serviceWorker?.addEventListener('controllerchange', prepare)
    return () => {
      window.removeEventListener('online', prepare)
      navigator.serviceWorker?.removeEventListener('controllerchange', prepare)
    }
  }, [client])
}
