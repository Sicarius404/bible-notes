'use client'

import { withRequestTimeout } from '@/lib/request-timeout'

import { useEffect, useSyncExternalStore } from 'react'
import { CancelledError, useQuery, useQueryClient } from '@tanstack/react-query'
import { downloadBibleNotes, getPocketBase } from '@bible-notes/pocketbase-client'
import type { BibleNote } from '@bible-notes/shared'
import { useAuth } from '@/components/providers/pocketbase-provider'
import { prepareBibleNoteShell } from '@/lib/bible-note-shell'
import { libraryRecords, type LibrarySnapshot } from '@/lib/offline-bible-note-library'
import { accessLibrarySnapshot, beginBibleNoteDownload, completeBibleNoteDownload, subscribeBibleNoteStorage } from '@/lib/offline-bible-note-storage'
import { currentLibraryDownloadAccess, subscribeLibraryDownloadConditions, useLibraryDownloadPolicy } from './use-library-download-policy'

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

export function useBibleNoteLibrary() {
  const { user, isAuthenticated } = useAuth()
  const account = useBibleNoteAccount()
  const online = useOnline()
  const policy = useLibraryDownloadPolicy()
  const client = useQueryClient()
  const canDownload = !!account && online && isAuthenticated

  const local = useQuery<LibrarySnapshot>({
    queryKey: bibleNoteLibraryKey(account),
    queryFn: () => accessLibrarySnapshot(account),
    enabled: !!account,
    networkMode: 'always',
    staleTime: Infinity,
  })
  useEffect(() => {
    if (!account) return
    const refresh = () => { void client.invalidateQueries({ queryKey: bibleNoteLibraryKey(account), exact: true }) }
    return subscribeBibleNoteStorage(account, 'bible-note-library', refresh)
  }, [account, client])
  const fetchLibrary = async (signal: AbortSignal, access: 'automatic' | 'manual') => {
    const pb = getPocketBase()
    const token = pb.authStore.token
    const request = new AbortController()
    const abort = () => request.abort()
    const check = () => {
      if (!navigator.onLine || currentLibraryDownloadAccess() !== access || !pb.authStore.isValid ||
        pb.authStore.token !== token || pb.authStore.record?.id !== user?.id) abort()
    }
    const unsubscribe = subscribeLibraryDownloadConditions(check)
    const unsubscribeAuth = pb.authStore.onChange(check)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    try {
      check()
      request.signal.throwIfAborted()
      const before = await beginBibleNoteDownload(account)
      check()
      request.signal.throwIfAborted()
      const notes = await withRequestTimeout(request.signal, 12_000, signal => downloadBibleNotes({
        requestKey: null, signal, headers: { Authorization: token },
      }))
      check()
      request.signal.throwIfAborted()
      if (notes.some((note) => note.user_id !== user?.id)) {
        throw new Error('The download returned notes for a different account.')
      }
      const snapshot = await completeBibleNoteDownload(account, before, notes, () => {
        check()
        return !request.signal.aborted
      })
      request.signal.throwIfAborted()
      client.setQueryData(bibleNoteLibraryKey(account), snapshot)
      return true
    } catch (error) {
      if (request.signal.aborted) throw new CancelledError({ revert: true })
      throw error
    } finally {
      unsubscribe()
      unsubscribeAuth()
      signal.removeEventListener('abort', abort)
    }
  }
  const download = useQuery({
    queryKey: ['bible-note-download', account],
    queryFn: ({ signal }) => fetchLibrary(signal, 'automatic'),
    enabled: canDownload && policy.access === 'automatic',
    refetchOnReconnect: 'always',
    refetchOnWindowFocus: true,
  })
  const manual = useQuery({
    queryKey: ['bible-note-manual-download', account],
    queryFn: ({ signal }) => fetchLibrary(signal, 'manual'),
    enabled: false,
    retry: false,
  })
  const shell = useQuery({
    queryKey: shellKey,
    queryFn: prepareBibleNoteShell,
    enabled: !!account,
    networkMode: 'always',
    staleTime: Infinity,
  })

  const ready = !!account && Array.isArray(local.data) && shell.data === true
  const fetching = download.isFetching || manual.isFetching
  const failed = local.isError || shell.isError ||
    (policy.access === 'automatic' && download.isError) || (policy.access === 'manual' && manual.isError)
  const status = ready ? 'Bible Notes available offline'
    : !canDownload ? 'Bible Notes offline library is unavailable'
      : fetching ? 'Preparing Bible Notes for offline use…'
        : failed ? 'Couldn’t prepare Bible Notes for offline use'
          : policy.access === 'wait-for-wifi' ? 'Waiting for Wi-Fi to download Bible Notes'
            : policy.access === 'manual' && !manual.isSuccess ? 'Waiting for you to start the Bible Notes download'
              : 'Preparing Bible Notes for offline use…'

  const notes: BibleNote[] | null = local.data ? libraryRecords(local.data) : null
  return {
    notes,
    isComplete: Array.isArray(local.data),
    loading: !!account && local.isPending,
    status,
    policy,
    canDownloadNow: canDownload && policy.access === 'manual' && !fetching,
    downloadNow: () => manual.refetch({ cancelRefetch: false }),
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
