'use client'

import { withRequestTimeout } from '@/lib/request-timeout'
import { useSyncQueue } from './use-sync-queue'
import { useCallback, useEffect } from 'react'
import { CancelledError, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { getPocketBase } from '@bible-notes/pocketbase-client'
import { ClientResponseError } from 'pocketbase'
import { useAuth } from '@/components/providers/pocketbase-provider'
import { prepareNoteShells } from '@/lib/bible-note-shell'
import { mergeLibraryDownload } from '@/lib/offline-bible-note-library'
import { accessOfflineCollection } from '@/lib/offline-bible-note-storage'
import { createBibleNoteId } from '@/lib/offline-bible-note-sync'
import {
  acknowledgeCollectionSave, claimCollectionDraft, collectionConflictToken, collectionRecoveryLinks, collectionValues,
  latestCollectionDraft, matchesCollectionFilters, noteCollections, queueCollectionSave, recoverLegacySermonDraft, removeCollectionRecord, sameCollectionValues, searchCollection,
  type CollectionDraftClaim, type CollectionFilters, type CollectionNote, type CollectionValues,
  type NoteCollection, type OfflineCollection,
} from '@/lib/offline-collections'
import { useBibleNoteAccount, useOnline } from './use-bible-note-library'
import {
  currentLibraryDownloadAccess, subscribeLibraryDownloadConditions, useLibraryDownloadPolicy,
} from './use-library-download-policy'

const collectionChanges = 'offline-collection-changes'
const refreshInterval = 60_000

function announceChange(account: string, collection: NoteCollection) {
  if (typeof BroadcastChannel === 'undefined') return
  const channel = new BroadcastChannel(collectionChanges)
  channel.postMessage([account, collection])
  channel.close()
}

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
    queryFn: () => accessOfflineCollection(account, collection, collection === 'sermons'
      ? (state) => recoverLegacySermonDraft(state, createBibleNoteId) : undefined),
    enabled: !!account,
    networkMode: 'always',
    staleTime: Infinity,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  })
  useEffect(() => {
    if (!account || typeof BroadcastChannel === 'undefined') return
    const channel = new BroadcastChannel(collectionChanges)
    const update = (event: MessageEvent<unknown>) => {
      if (Array.isArray(event.data) && event.data[0] === account && event.data[1] === collection) {
        void client.invalidateQueries({ queryKey: key(account, collection), exact: true })
      }
    }
    channel.addEventListener('message', update)
    return () => channel.close()
  }, [account, client, collection])
  const change = useCallback(async (update: (state: OfflineCollection) => OfflineCollection) => {
    if (!account) throw new Error('Sign in to save your work.')
    let changed = false
    const state = await accessOfflineCollection(account, collection, (previous) => {
      const next = update(previous)
      changed = next !== previous
      return next
    })
    client.setQueryData(key(account, collection), state)
    if (changed) announceChange(account, collection)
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

  const download = async (signal: AbortSignal, access: 'automatic' | 'manual' | 'explicit', requested = collections) => {
    const pb = getPocketBase()
    const token = pb.authStore.token
    const request = new AbortController()
    const abort = () => request.abort()
    const check = () => {
      if (!navigator.onLine || !hasSession(account) || pb.authStore.token !== token ||
        (access === 'explicit' ? currentLibraryDownloadAccess() === 'wait-for-wifi' : currentLibraryDownloadAccess() !== access)) abort()
    }
    const unsubscribe = subscribeLibraryDownloadConditions(check)
    const unsubscribeAuth = pb.authStore.onChange(check)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    const results = await Promise.allSettled(requested.map(async (collection) => {
      check()
      request.signal.throwIfAborted()
      const before = await accessOfflineCollection(account, collection, (state) => ({
        ...state, downloadGeneration: (state.downloadGeneration ?? 0) + 1,
      }))
      const generation = before.downloadGeneration ?? 0
      check()
      request.signal.throwIfAborted()
      const notes = await withRequestTimeout(request.signal, 12_000, (requestSignal) =>
        pb.collection(collection).getFullList<CollectionNote>({
          sort: 'id', requestKey: null, signal: requestSignal, headers: { Authorization: token },
        }))
      check()
      request.signal.throwIfAborted()
      if (notes.some((note) => note.user_id !== user?.id)) throw new Error('Unexpected note owner.')
      const state = await accessOfflineCollection(account, collection, (current) => {
        check()
        if (request.signal.aborted || (current.appliedDownloadGeneration ?? 0) >= generation) return current
        // Before the first full download, confirmations live only in records.
        const currentRecords = current.library ?? Object.values(current.records)
        const library = mergeLibraryDownload(
          before.library ?? Object.values(before.records),
          currentRecords,
          notes.filter((note) => !current.deletedIds?.[note.id]),
        )
        const ids = new Set(library.map((note) => note.id))
        // A list response can miss a record during concurrent pagination.
        // Treat absence as provisional: block late acknowledgements until a
        // later complete response confirms the record is present again.
        const absentIds = { ...current.absentIds }
        for (const note of notes) delete absentIds[note.id]
        for (const record of currentRecords) if (!ids.has(record.id)) absentIds[record.id] = true
        return { ...current, library, records: {}, absentIds, appliedDownloadGeneration: generation, lastDownloadAt: Date.now() }
      })
      request.signal.throwIfAborted()
      client.setQueryData(key(account, collection), state)
      announceChange(account, collection)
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
    refetchInterval: refreshInterval,
    refetchIntervalInBackground: false,
  })
  const manual = useQuery({
    queryKey: ['note-collection-manual-download', account],
    queryFn: ({ signal }) => download(signal, 'manual'),
    enabled: false,
    retry: false,
  })
  const sermonSync = useQuery({
    queryKey: ['sermon-sync-now', account],
    networkMode: 'always',
    queryFn: async ({ signal }) => {
      if (!canDownload) throw new Error('Connect to the internet and sign in to sync.')
      // Acknowledgement can expose another revision for the same ID. Drain a
      // bounded number of passes; any remaining saves stay durable for retry.
      for (let i = 0; i < 5; i++) {
        signal.throwIfAborted()
        if (!await flushCollectionQueue(account, 'sermons', client, true)) break
        const state = await accessOfflineCollection(account, 'sermons')
        if (!Object.values(state.work).some((job) => job.queued && !job.conflict && !job.rejected)) break
      }
      signal.throwIfAborted()
      const waitForWifi = currentLibraryDownloadAccess() === 'wait-for-wifi'
      if (!waitForWifi) await download(signal, 'explicit', ['sermons'])
      const state = await accessOfflineCollection(account, 'sermons')
      const work = Object.values(state.work)
      if (work.some((job) => job.queued && !job.conflict && !job.rejected)) {
        throw new Error('Some saves are still waiting to sync.')
      }
      return work.some((job) => job.conflict || job.rejected) ? 'review' : waitForWifi ? 'wifi' : 'complete'
    },
    enabled: false,
    retry: false,
  })
  const shells = useQuery({
    queryKey: ['note-collection-shells'],
    queryFn: () => prepareNoteShells([
      '/', '/settings', ...Object.values(noteCollections).flatMap(({ path }) => [path, `${path}/offline`]),
      '/sermons/new', '/small-groups/new',
    ]),
    enabled: !!account,
    networkMode: 'always',
    staleTime: Infinity,
  })
  return { shellsReady: shells.data === true, downloading: automatic.isFetching || manual.isFetching,
    failed: automatic.isError || manual.isError || shells.isError,
    downloadNow: () => manual.refetch({ cancelRefetch: false }),
    syncSermonsNow: () => sermonSync.refetch({ cancelRefetch: false }),
    syncedAt: sermonSync.dataUpdatedAt, syncingSermons: sermonSync.isFetching, sermonSyncFailed: sermonSync.isError,
    sermonSyncNeedsReview: sermonSync.data === 'review', sermonSyncWaitingWifi: sermonSync.data === 'wifi' }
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
  const remote = useQuery<ReturnType<typeof searchCollection<CollectionNote<K>>>>({
    queryKey: ['collection-list', account, collection, filters],
    queryFn: ({ signal }) => withRequestTimeout(signal, 8000, (requestSignal) => new Promise((resolve, reject) => {
      const abort = () => reject(new Error('Couldn’t load this list in time.'))
      if (requestSignal.aborted) return abort()
      requestSignal.addEventListener('abort', abort, { once: true })
      void fetchList().then(resolve, reject).finally(() => requestSignal.removeEventListener('abort', abort))
    })),
    enabled: canUseServer && !local.data?.library,
    retry: 1,
  })
  const submitted = Object.entries(local.data?.work ?? {}).flatMap(([id, item]) => {
    const pending = item.next ?? item.queued
    if (!pending || item.conflict?.server === null || local.data?.deletedIds?.[id]) return []
    return [{
      ...pending.base,
      id: pending.id,
      ...pending.values,
      ...(pending.savedAt ? { updated_at: new Date(pending.savedAt).toISOString() } : {}),
    } as CollectionNote<K>]
  })
  const fallback = local.data?.library as CollectionNote<K>[] | null | undefined
  const cached = new Map<string, CollectionNote<K>>((fallback ?? remote.data?.items ?? [])
    .filter((note) => !local.data?.deletedIds?.[note.id]).map((note) => [note.id, note]))
  // Local edits can move a server result out of the current search.
  const overlay = (note: CollectionNote<K>) => {
    if (fallback || !remote.data || matchesCollectionFilters(note, filters)) cached.set(note.id, note)
    else cached.delete(note.id)
  }
  for (const note of Object.values(local.data?.records ?? {}) as CollectionNote<K>[]) {
    if (!local.data?.deletedIds?.[note.id] && (!cached.get(note.id) || cached.get(note.id)!.updated_at < note.updated_at)) {
      overlay(note)
    }
  }
  for (const note of submitted) overlay(note)
  // Preserve server pagination before the full local snapshot arrives.
  const data = fallback || (!remote.data && cached.size) ? searchCollection([...cached.values()], filters)
    : remote.data ? { ...remote.data, items: [...cached.values()] } : undefined
  const ready = !!fallback && downloads.shellsReady
  const label = noteCollections[collection].label
  const status = ready ? `${label} available offline`
    : downloads.downloading ? `Preparing ${label} for offline use…`
      : downloads.failed ? `Couldn’t prepare ${label} for offline use`
        : `${label} offline library is unavailable`
  const recovery = collectionRecoveryLinks(local.data, data?.items ?? [])
  return { data, recovery, isLoading: !data && (local.isPending || (canUseServer && remote.isLoading)),
    isError: !data && (local.isError || remote.isError),
    retry: () => remote.refetch(), status, canUseServer, local,
    syncedAt: downloads.syncedAt, syncNow: downloads.syncSermonsNow, syncing: downloads.syncingSermons, syncFailed: downloads.sermonSyncFailed,
    syncNeedsReview: downloads.sermonSyncNeedsReview, syncWaitingWifi: downloads.sermonSyncWaitingWifi }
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
  const fetched = remote.data
  const latest = fetched && (!cached || fetched.updated_at > cached.updated_at) ? fetched : cached
  const note = work?.deleted ? work.saved : local.data?.deletedIds?.[id] ? undefined
    : latest ?? latestCollectionDraft(work)?.base ?? work?.queued?.base
  return { note: note as CollectionNote<K> | undefined, work, workKey, canUseServer,
    retry: () => remote.refetch(),
    loading: local.isPending || (!note && !latestCollectionDraft(work) && !work?.queued && canUseServer && remote.isFetching) }
}

type ConflictChoice = 'keep-local' | 'keep-server' | 'save-as-new' | 'keep-deletion'

export function useCollectionWork(collection: NoteCollection, id: string) {
  const { data, change, isPending, isError } = useOfflineCollection(collection)
  const work = data?.work[id]
  const persist = async (values: CollectionValues, base: CollectionNote | null,
    action: 'draft' | 'save' | 'create', session?: string, afterRevision?: string, claim?: CollectionDraftClaim) => {
    const createdId = action === 'create' ? (id === 'new' ? createBibleNoteId() : id) : undefined
    await change((state) => {
      const key = createdId ?? id
      const previous = state.work[key] ?? {}
      const current = action === 'draft' ? previous : claimCollectionDraft(previous, session, claim)
      const followsSaved = !!current.saved && (!!session && current.savedSession === session ||
        !!afterRevision && current.savedRevision === afterRevision)
      const writeBase = followsSaved ? current.saved! : base
      const normalized = collectionValues(collection, values)
      if (action === 'draft') {
        const draft = { values: normalized, base: writeBase, savedAt: Date.now(), afterRevision, revision: crypto.randomUUID() }
        const updated = session ? { ...current, drafts: { ...current.drafts, [session]: draft } } : { ...current, draft }
        return { ...state, work: { ...state.work, [key]: updated } }
      }
      const oldDraft = createdId && id === 'new' ? claimCollectionDraft(state.work[id] ?? {}, session, claim) : undefined
      let preserved = oldDraft
      if (oldDraft) {
        const drafts = { ...oldDraft.drafts }
        if (session && drafts[session] && sameCollectionValues(drafts[session].values, normalized)) delete drafts[session]
        preserved = { ...oldDraft, drafts,
          draft: oldDraft.draft && !sameCollectionValues(oldDraft.draft.values, normalized) ? oldDraft.draft : undefined }
      }
      const target = writeBase?.id ?? current.queued?.id ?? createdId ?? id
      const next = queueCollectionSave(current, {
        id: target, values: normalized, base: writeBase, session, afterRevision, revision: crypto.randomUUID(), savedAt: Date.now(),
      })
      return { ...state, work: { ...state.work, ...(preserved ? { [id]: preserved } : {}), [key]: next } }
    })
    return createdId
  }
  const clear = (session?: string) => change((state) => {
    const current = state.work[id]
    if (!current) return state
    if (!session) return { ...state, work: { ...state.work, [id]: { ...current, draft: undefined } } }
    const drafts = { ...current.drafts }
    delete drafts[session]
    return { ...state, work: { ...state.work, [id]: { ...current, drafts } } }
  })
  const resolve = async (token: string, choice: ConflictChoice) => {
    let changed = false
    const result = await change((state) => {
      const current = state.work[id]
      if (!current?.conflict || !current.queued || collectionConflictToken(current) !== token) return state
      changed = true
    const { server, unavailable } = current.conflict
    const latest = current.next ?? current.queued
    const keep = choice === 'keep-local' || choice === 'save-as-new'
    const competing = current.competing ?? []
    // If the current ID no longer exists, keep untouched competing text in
    // the local recovery UI; don't auto-create it under the deleted ID.
    const queued = keep ? {
      ...latest, id: server?.id ?? createBibleNoteId(), base: server, revision: crypto.randomUUID(), attempted: false,
    } : server ? competing[0] : undefined
    const removed = server || unavailable ? state : removeCollectionRecord(state, id)
    const records = { ...removed.records }
    if (server) records[id] = server
    const drafts = { ...current.drafts }
    if (!server && !keep) {
      for (const job of unavailable ? [latest, ...competing] : competing) {
        drafts[job.revision] = { base: job.base, values: job.values, savedAt: Date.now() }
      }
    }
    return {
      ...removed,
      records,
      library: server && state.library ? [...state.library.filter((note) => note.id !== id), server] : removed.library,
      work: { ...state.work, [id]: {
        draft: current.draft ?? (!keep && current.next ? { base: server, values: current.next.values } : undefined),
        drafts, queued,
        competing: keep ? competing : server ? competing.slice(1) : undefined,
        saved: server ?? undefined, deleted: !server && !unavailable,
        copyingUnavailable: !server && !!unavailable && keep,
      } },
    }
    })
    if (!changed) throw new Error('This conflict changed. Review both versions again.')
    return result
  }

  return { work, isPending, isError, persist, clear, resolve }
}

// Manual Sync and the background scheduler share a per-account/collection
// lock so an explicit refresh cannot compete with an in-flight queue pass.
const runningQueues = new Map<string, Promise<boolean>>()
const queueFailures = new Map<string, { count: number; retryAt: number }>()

function flushCollectionQueue(account: string, collection: NoteCollection, client: QueryClient, manual = false) {
  const token = JSON.stringify([account, collection])
  const pending = runningQueues.get(token)
  if (pending) return pending
  const retry = queueFailures.get(token)
  if (!manual && retry && Date.now() < retry.retryAt) return Promise.resolve(false)
  const pass = sendCollectionQueue(account, collection, client).then((success) => {
    if (success) queueFailures.delete(token)
    else {
      const count = (retry?.count ?? 0) + 1
      queueFailures.set(token, { count, retryAt: Date.now() + Math.min(120_000, 3000 * 2 ** (count - 1)) })
    }
    return success
  }).finally(() => runningQueues.delete(token))
  runningQueues.set(token, pass)
  return pass
}

async function sendCollectionQueue(account: string, collection: NoteCollection, client: QueryClient) {
  const change = async (update: (state: OfflineCollection) => OfflineCollection) => {
    let changed = false
    const state = await accessOfflineCollection(account, collection, (before) => {
      const after = update(before)
      changed = after !== before
      return after
    })
    client.setQueryData(key(account, collection), state)
    if (changed) announceChange(account, collection)
    return state
  }
  const state = await accessOfflineCollection(account, collection)
  let reachedServer = true
  for (const [id, entry] of Object.entries(state.work)) {
    if (!entry.queued || entry.conflict || entry.rejected) continue
    if (!navigator.onLine || !hasSession(account)) return false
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
      const saved = await withRequestTimeout(new AbortController().signal, 10_000, (signal) =>
        pb.send<CollectionNote>(`/api/offline-notes/${collection}/${job.id}`, {
          method: 'POST',
          body: { base: job.base, values: job.values, revision: job.revision, copyFrom: id },
          requestKey: null, signal,
        }))
      const acknowledged = await change((snapshot) => acknowledgeCollectionSave(snapshot, id, job.revision, saved))
      if (!acknowledged.deletedIds?.[saved.id] && !acknowledged.absentIds?.[saved.id]) {
        client.setQueryData<CollectionNote>(detailKey(account, collection, saved.id), (note) =>
          note && note.updated_at > saved.updated_at ? note : saved,
        )
      }
      void client.invalidateQueries({ queryKey: ['collection-list', account, collection] })
    } catch (error) {
      if (!(error instanceof ClientResponseError) || !error.status || [401, 408, 429].includes(error.status) ||
        error.status >= 500) {
        reachedServer = false
        continue
      }
      const { code, data: payload } = error.response
      const conflict = code === 'offline_note_changed' && payload?.note ? { server: payload.note as CollectionNote }
        : code === 'offline_note_deleted' ? { server: null }
          : code === 'offline_note_missing' && job.base ? { server: null, unavailable: true } : undefined
      await change((snapshot) => {
        const previous = snapshot.work[id]
        if (previous?.queued?.revision !== job.revision) return snapshot
        return { ...snapshot, work: { ...snapshot.work, [id]: { ...previous, conflict, rejected: !conflict } } }
      })
    }
  }
  return reachedServer
}

function useSyncCollection(collection: NoteCollection) {
  const account = useBibleNoteAccount()
  const { data } = useOfflineCollection(collection)
  const client = useQueryClient()
  const pending = Object.values(data?.work ?? {}).flatMap((entry) =>
    entry.queued && !entry.conflict && !entry.rejected ? [entry.queued.revision, entry.next?.revision] : [],
  )
  const sync = useCallback(async () => {
    await flushCollectionQueue(account, collection, client)
  }, [account, client, collection])
  useEffect(() => {
    const reconnect = () => queueFailures.delete(JSON.stringify([account, collection]))
    window.addEventListener('online', reconnect)
    return () => window.removeEventListener('online', reconnect)
  }, [account, collection])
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
