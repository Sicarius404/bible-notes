'use client'

import { withRequestTimeout } from '@/lib/request-timeout'
import { useSyncQueue } from './use-sync-queue'
import { useCallback, useEffect } from 'react'
import { CancelledError, useQuery, useQueryClient } from '@tanstack/react-query'
import { getPocketBase } from '@bible-notes/pocketbase-client'
import { ClientResponseError } from 'pocketbase'
import { useAuth } from '@/components/providers/pocketbase-provider'
import { prepareNoteShells } from '@/lib/bible-note-shell'
import { mergeLibraryDownload } from '@/lib/offline-bible-note-library'
import { accessOfflineCollection } from '@/lib/offline-bible-note-storage'
import { createBibleNoteId } from '@/lib/offline-bible-note-sync'
import {
  acknowledgeCollectionSave, collectionRecoveryLinks, collectionValues, noteCollections, searchCollection,
  type CollectionFilters, type CollectionNote, type CollectionValues,
  type NoteCollection, type OfflineCollection,
} from '@/lib/offline-collections'
import { useBibleNoteAccount, useOnline } from './use-bible-note-library'
import {
  currentLibraryDownloadAccess, subscribeLibraryDownloadConditions, useLibraryDownloadPolicy,
} from './use-library-download-policy'

const collections = Object.keys(noteCollections) as NoteCollection[]
const key = (account: string, collection: NoteCollection) => ['offline-collection', account, collection]
const detailKey = (account: string, collection: NoteCollection, id: string) => ['collection-record', account, collection, id]

function hasSession(account: string) {
  const { baseURL, authStore } = getPocketBase()
  return authStore.isValid && JSON.stringify([baseURL, authStore.record?.id]) === account
}

export function useOfflineCollection(collection: NoteCollection) {
  const account = useBibleNoteAccount()
  const client = useQueryClient()
  const query = useQuery({
    queryKey: key(account, collection),
    queryFn: () => accessOfflineCollection(account, collection),
    enabled: !!account,
    networkMode: 'always',
    staleTime: Infinity,
    refetchOnWindowFocus: 'always',
  })
  const change = useCallback(async (update: (state: OfflineCollection) => OfflineCollection) => {
    if (!account) throw new Error('Sign in to save your work.')
    const state = await accessOfflineCollection(account, collection, update)
    client.setQueryData(key(account, collection), state)
    return state
  }, [account, client, collection])

  return { ...query, change }
}

export function useCollectionDownloads() {
  const account = useBibleNoteAccount()
  const online = useOnline()
  const { isAuthenticated, user } = useAuth()
  const policy = useLibraryDownloadPolicy()
  const client = useQueryClient()
  const canDownload = !!account && isAuthenticated && online

  const download = async (signal: AbortSignal, access: 'automatic' | 'manual') => {
    const pb = getPocketBase()
    const token = pb.authStore.token
    const request = new AbortController()
    const abort = () => request.abort()
    const check = () => {
      if (!navigator.onLine || !hasSession(account) || pb.authStore.token !== token ||
        currentLibraryDownloadAccess() !== access) abort()
    }
    const unsubscribe = subscribeLibraryDownloadConditions(check)
    const unsubscribeAuth = pb.authStore.onChange(check)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    const results = await Promise.allSettled(collections.map(async (collection) => {
      check()
      request.signal.throwIfAborted()
      const before = await accessOfflineCollection(account, collection)
      check()
      request.signal.throwIfAborted()
      const notes = await pb.collection(collection).getFullList<CollectionNote>({
        sort: 'id', requestKey: null, signal: request.signal, headers: { Authorization: token },
      })
      check()
      request.signal.throwIfAborted()
      if (notes.some((note) => note.user_id !== user?.id)) throw new Error('Unexpected note owner.')
      const state = await accessOfflineCollection(account, collection, (current) => {
        check()
        if (request.signal.aborted) return current
        // Before the first full download, confirmations live only in records.
        const library = mergeLibraryDownload(
          before.library ?? Object.values(before.records),
          current.library ?? Object.values(current.records),
          notes,
        )
        return { ...current, library, records: {} }
      })
      request.signal.throwIfAborted()
      client.setQueryData(key(account, collection), state)
    }))
    unsubscribe()
    unsubscribeAuth()
    signal.removeEventListener('abort', abort)
    if (request.signal.aborted) throw new CancelledError({ revert: true })
    const failed = results.find((result) => result.status === 'rejected')
    if (failed) throw failed.reason
    return true
  }

  const automatic = useQuery({
    queryKey: ['note-collection-download', account],
    queryFn: ({ signal }) => download(signal, 'automatic'),
    enabled: canDownload && policy.access === 'automatic',
    refetchOnReconnect: 'always',
    refetchOnWindowFocus: true,
  })
  const manual = useQuery({
    queryKey: ['note-collection-manual-download', account],
    queryFn: ({ signal }) => download(signal, 'manual'),
    enabled: false,
    retry: false,
  })
  const shells = useQuery({
    queryKey: ['note-collection-shells'],
    queryFn: () => prepareNoteShells([
      '/settings', ...Object.values(noteCollections).flatMap(({ path }) => [path, `${path}/offline`]),
      '/sermons/new', '/small-groups/new',
    ]),
    enabled: !!account,
    networkMode: 'always',
    staleTime: Infinity,
  })
  return { shellsReady: shells.data === true, downloading: automatic.isFetching || manual.isFetching,
    failed: automatic.isError || manual.isError || shells.isError, downloadNow: () => manual.refetch({ cancelRefetch: false }) }
}

function useRefreshCollectionShells() {
  const client = useQueryClient()
  useEffect(() => {
    const refresh = () => { void client.invalidateQueries({ queryKey: ['note-collection-shells'] }) }
    window.addEventListener('online', refresh)
    navigator.serviceWorker?.addEventListener('controllerchange', refresh)
    return () => {
      window.removeEventListener('online', refresh)
      navigator.serviceWorker?.removeEventListener('controllerchange', refresh)
    }
  }, [client])

}

export function useCollectionList<K extends NoteCollection>(
  collection: K, filters: CollectionFilters, fetchList: () => Promise<ReturnType<typeof searchCollection<CollectionNote<K>>>>,
) {
  const online = useOnline()
  const { isAuthenticated } = useAuth()
  const account = useBibleNoteAccount()
  const canUseServer = online && isAuthenticated
  const local = useOfflineCollection(collection)
  const downloads = useCollectionDownloads()
  const remote = useQuery({
    queryKey: ['collection-list', account, collection, filters],
    queryFn: fetchList,
    enabled: canUseServer,
  })
  const submitted = Object.values(local.data?.work ?? {}).flatMap((item) => {
    const pending = item.next ?? item.queued
    if (!pending || item.conflict?.server === null) return []
    return [{
      ...pending.base,
      id: pending.id,
      ...pending.values,
    } as CollectionNote<K>]
  })
  const fallback = local.data?.library as CollectionNote<K>[] | null | undefined
  const localResults = fallback ?? (canUseServer ? remote.data?.items : undefined)
  const newItems = submitted.filter((item) => !localResults?.some((note) => note.id === item.id))
  const data = canUseServer && remote.data && (!fallback || newItems.length === 0) ? remote.data
    : localResults || newItems.length ? searchCollection([...localResults ?? [], ...newItems], filters) : undefined
  const ready = !!fallback && downloads.shellsReady
  const label = noteCollections[collection].label
  const status = ready ? `${label} available offline`
    : downloads.downloading ? `Preparing ${label} for offline use…`
      : downloads.failed ? `Couldn’t prepare ${label} for offline use`
        : `${label} offline library is unavailable`
  const recovery = collectionRecoveryLinks(local.data, data?.items ?? [])
  return { data, recovery, isLoading: !data && (local.isPending || (canUseServer && remote.isLoading)), status, canUseServer, local }
}

export function useCollectionRecord<K extends NoteCollection>(collection: K, id: string) {
  const account = useBibleNoteAccount()
  const online = useOnline()
  const { isAuthenticated } = useAuth()
  const local = useOfflineCollection(collection)
  const canUseServer = online && isAuthenticated
  const remote = useQuery({
    queryKey: detailKey(account, collection, id),
    queryFn: ({ signal }) => withRequestTimeout(signal, 8000, (requestSignal) => getPocketBase().collection(collection).getOne<CollectionNote<K>>(id, {
      requestKey: null, signal: requestSignal,
    })),
    retry: false,
    enabled: canUseServer && !!id,
  })
  const snapshot = local.data?.library?.find((note) => note.id === id)
  const remembered = local.data?.records[id]
  const workKey = local.data?.work[id] ? id : Object.keys(local.data?.work ?? {}).find((idKey) =>
    local.data?.work[idKey].queued?.id === id,
  ) ?? id
  const work = local.data?.work[workKey]
  const cached = snapshot && (!remembered || snapshot.updated_at > remembered.updated_at) ? snapshot : remembered
  const fetched = canUseServer ? remote.data : undefined
  const latest = fetched && (!cached || fetched.updated_at > cached.updated_at) ? fetched : cached
  const note = work?.deleted ? work.saved : latest ?? work?.draft?.base ?? work?.queued?.base
  return { note: note as CollectionNote<K> | undefined, work, workKey, canUseServer,
    retry: () => remote.refetch(),
    loading: local.isPending || (!note && !work?.draft && !work?.queued && canUseServer && remote.isFetching) }
}

type ConflictChoice = 'keep-local' | 'keep-server' | 'save-as-new' | 'keep-deletion'

export function useCollectionWork(collection: NoteCollection, id: string) {
  const { data, change, isPending, isError } = useOfflineCollection(collection)
  const work = data?.work[id]
  const persist = async (values: CollectionValues, base: CollectionNote | null, action: 'draft' | 'save' | 'create') => {
    const createdId = action === 'create' ? createBibleNoteId() : undefined
    await change((state) => {
      const current = state.work[id] ?? {}
      const updatedWork = { ...current }
      const normalized = collectionValues(collection, values)
      if (createdId) {
        return { ...state, work: { ...state.work, [id]: {}, [createdId]: {
          queued: { id: createdId, values: normalized, base: null, revision: crypto.randomUUID() },
        } } }
      }
      if (action === 'draft') {
        updatedWork.draft = { values: normalized, base }
      } else {
        const nextSubmission = {
          id: base?.id ?? current.queued?.id ?? createBibleNoteId(),
          values: normalized,
          base,
          revision: crypto.randomUUID(),
        }
        // Once a request has started it may already have committed. Confirm that
        // revision first, then send the user's newer explicit save.
        if (current.queued?.attempted && !current.rejected) updatedWork.next = nextSubmission
        else {
          updatedWork.queued = nextSubmission
          updatedWork.next = undefined
          updatedWork.rejected = false
        }
        updatedWork.draft = undefined
      }
      return { ...state, work: { ...state.work, [id]: updatedWork } }
    })
    return createdId
  }
  const clear = () => change((state) => {
    const current = state.work[id]
    return current ? { ...state, work: { ...state.work, [id]: { ...current, draft: undefined } } } : state
  })
  const resolve = (revision: string, choice: ConflictChoice) => change((state) => {
    const current = state.work[id]
    if (!current?.conflict || current.queued?.revision !== revision) return state
    const { server } = current.conflict
    const latest = current.next ?? current.queued
    const keep = choice === 'keep-local' || choice === 'save-as-new'
    const queued = keep ? {
      ...latest,
      id: server?.id ?? createBibleNoteId(),
      base: server,
      revision: crypto.randomUUID(),
      attempted: false,
    } : undefined
    const records = { ...state.records }
    if (server) records[id] = server
    else delete records[id]
    return {
      ...state,
      records,
      library: state.library && [...state.library.filter((note) => note.id !== id), ...server ? [server] : []],
      work: { ...state.work, [id]: {
        draft: current.draft ?? (!keep && current.next ? { base: server, values: current.next.values } : undefined),
        queued,
        saved: server ?? undefined,
        deleted: !server,
      } },
    }
  })

  return { work, isPending, isError, persist, clear, resolve }
}

function useSyncCollection(collection: NoteCollection) {
  const account = useBibleNoteAccount()
  const { data, change } = useOfflineCollection(collection)
  const client = useQueryClient()
  const pending = Object.values(data?.work ?? {}).flatMap((entry) =>
    entry.queued && !entry.conflict && !entry.rejected ? [entry.queued.revision, entry.next?.revision] : [],
  )

  const sync = useCallback(async () => {
    const state = await accessOfflineCollection(account, collection)
    const jobs = Object.entries(state.work)
    for (const [id, entry] of jobs) {
      if (!entry.queued || entry.conflict || entry.rejected) continue
      if (!navigator.onLine || !hasSession(account)) break
      const current = await change((snapshot) => {
        const work = snapshot.work[id]
        if (!work?.queued || work.conflict || work.rejected || work.queued.attempted) return snapshot
        return { ...snapshot, work: { ...snapshot.work, [id]: { ...work, queued: { ...work.queued, attempted: true } } } }
      })
      const work = current.work[id]
      const job = work?.queued
      if (!job || work.conflict || work.rejected || !hasSession(account) || !navigator.onLine) continue
      try {
        const pb = getPocketBase()
        const saved = await pb.send<CollectionNote>(`/api/offline-notes/${collection}/${job.id}`, {
          method: 'POST',
          body: { base: job.base, values: job.values, revision: job.revision, copyFrom: id },
          requestKey: null, signal: AbortSignal.timeout?.(10_000),
        })
        await change((snapshot) => acknowledgeCollectionSave(snapshot, id, job.revision, saved))
        client.setQueryData<CollectionNote>(detailKey(account, collection, saved.id), (note) =>
          note && note.updated_at > saved.updated_at ? note : saved,
        )
        void client.invalidateQueries({ queryKey: ['collection-list', account, collection] })
      } catch (error) {
        if (!(error instanceof ClientResponseError) || !error.status || [401, 408, 429].includes(error.status) ||
          error.status >= 500) continue
        const { code, data: payload } = error.response
        const conflict = code === 'offline_note_changed' && payload?.note ? { server: payload.note as CollectionNote }
          : code === 'offline_note_deleted' ? { server: null } : undefined
        await change((snapshot) => {
          const previous = snapshot.work[id]
          if (previous?.queued?.revision !== job.revision) return snapshot
          return { ...snapshot, work: { ...snapshot.work, [id]: { ...previous, conflict, rejected: !conflict } } }
        })
      }
    }
  }, [account, change, client, collection])
  useSyncQueue(account, collection, pending, sync, 3000)
}

export function usePrepareOfflineCollections() {
  useCollectionDownloads()
  useRefreshCollectionShells()
  useSyncCollection('sermons')
  useSyncCollection('small_group_notes')
  useSyncCollection('revelations')
  useSyncCollection('legacy_sermons')
}
