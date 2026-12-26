'use client'

import { withRequestTimeout } from '@/lib/request-timeout'

import { useSyncQueue } from './use-sync-queue'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { getPocketBase } from '@bible-notes/pocketbase-client'
import type { BibleNote } from '@bible-notes/shared'
import { ClientResponseError } from 'pocketbase'
import { acknowledgeBibleNoteEdit, accessBibleNoteEdits, rememberBibleNoteInLibrary, recordBibleNoteDeletion, subscribeBibleNoteStorage, type BibleNoteEdit, type BibleNoteEdits } from '@/lib/offline-bible-note-storage'
import { bibleNoteCreateTransport, createBibleNoteId, syncBibleNoteCreate, type BibleNoteValues } from '@/lib/offline-bible-note-sync'
import {
  recordBibleNoteCreateConflict,
  mergeQueuedSave,
  preserveBibleEditorDraft,
  resolveBibleNoteConflict,
  resolveCompetingBibleNoteSave,
  sameBibleNoteValues,
  type BibleNoteConflictChoice,
  type CompetingBibleNoteSaveChoice,
} from '@/lib/bible-note-conflict'
import { bibleNoteLibraryKey, useBibleNoteAccount } from './use-bible-note-library'

export function useBibleNoteEdits() {
  const account = useBibleNoteAccount()
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['bible-note-edits', account],
    queryFn: () => accessBibleNoteEdits(account),
    networkMode: 'always',
    enabled: !!account,
    staleTime: Infinity,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  })
  useEffect(() => {
    if (!account) return
    const refresh = () => { void client.invalidateQueries({ queryKey: ['bible-note-edits', account], exact: true }) }
    const unsubscribe = subscribeBibleNoteStorage(account, 'bible-note-edits', refresh)
    window.addEventListener('online', refresh)
    return () => {
      unsubscribe()
      window.removeEventListener('online', refresh)
    }
  }, [account, client])

  const updateEdits = useCallback(async (change: (edits: BibleNoteEdits) => BibleNoteEdits) => {
    const edits = await accessBibleNoteEdits(account, change)
    client.setQueryData(['bible-note-edits', account], edits)
    return edits
  }, [account, client])

  const update = useCallback(async (id: string, change: (edit?: BibleNoteEdit) => BibleNoteEdit | undefined) => {
    const edits = await updateEdits((current) => {
      const next = change(current[id])
      return next && next !== current[id] ? { ...current, [id]: next } : current
    })
    return edits[id]
  }, [updateEdits])

  return { ...query, update, updateEdits }
}

export function useBibleNoteEdit(note: BibleNote | undefined) {
  const edits = useBibleNoteEdits()
  const { update } = edits
  const account = useBibleNoteAccount()
  const client = useQueryClient()
  const [writeFailed, setWriteFailed] = useState(false)
  const editorSession = useRef<string | undefined>(undefined)

  const write = useCallback(async (values: BibleNoteValues, submit: boolean, baseline?: BibleNoteValues) => {
    if (!note) return false
    const session = editorSession.current ??= crypto.randomUUID()
    try {
      await update(note.id, (previous) => {
        const base = previous?.syncedSession === session && previous.base.updated_at > note.updated_at
          ? previous.base : note
        const current = previous ?? { base }
        const clearOwnDraft = () => preserveBibleEditorDraft(current, session, base, baseline)
        const keepDraft = () => preserveBibleEditorDraft(current, session, base, baseline, values)
        if (!submit) {
          const saved = previous?.next ?? previous?.queued
          return saved?.session === session && sameBibleNoteValues(saved.values, values)
            ? clearOwnDraft() : keepDraft()
        }
        if (previous?.competingSave || (previous?.queued && (previous.queued.session !== session ||
          (previous.next && previous.next.session !== session)))) {
          const pending = { id: note.id, revision: crypto.randomUUID(), values, session, base }
          return mergeQueuedSave(clearOwnDraft(), pending)
        }
        if (previous?.queued?.attempted && !previous.needsAttention) {
          return { ...clearOwnDraft(), next: {
            id: previous.queued.id, values, session, base, revision: crypto.randomUUID(),
          } }
        }
        if (previous?.queued?.attempted) return keepDraft()
        const create = previous?.originalDeleted || previous?.originalMissing
        return {
          ...clearOwnDraft(),
          base,
          originalDeleted: previous?.originalDeleted,
          replacementId: previous?.replacementId,
          conflict: undefined,
          needsAttention: undefined,
          next: undefined,
          queued: {
            id: create ? previous?.queued?.id ?? createBibleNoteId() : note.id,
            values,
            revision: crypto.randomUUID(),
            session,
            create,
          },
        }
      })
      setWriteFailed(false)
      return true
    } catch {
      setWriteFailed(true)
      return false
    }
  }, [note, update])

  const resolve = useCallback(async (token: string, choice: BibleNoteConflictChoice) => {
    if (!note) return
    let applied = false
    try {
      const result = await update(note.id, (current) => {
        const next = resolveBibleNoteConflict(current, token, choice)
        applied = !!next
        return next ?? current
      })
      if (!applied || !result) return
      if ((result.originalDeleted && !result.originalMissing) || choice.kind === 'keep-server') {
        await rememberBibleNote(client, account, note.id, result.originalDeleted ? null : result.base)
        void client.invalidateQueries({ queryKey: ['bible-notes'] })
        if (choice.kind === 'keep-server') {
          void client.invalidateQueries({ queryKey: ['bible-note', account, note.id] })
        }
      }
      setWriteFailed(false)
      return result
    } catch {
      setWriteFailed(true)
    }
  }, [account, client, note, update])

  const resolveCompeting = useCallback(async (token: string, choice: CompetingBibleNoteSaveChoice) => {
    if (!note) return
    let applied = false
    try {
      const result = await update(note.id, (current) => {
        const next = resolveCompetingBibleNoteSave(current, token, choice)
        applied = !!next
        return next ?? current
      })
      if (!applied || !result) return
      setWriteFailed(false)
      return result
    } catch {
      setWriteFailed(true)
    }
  }, [note, update])

  return {
    resolve,
    resolveCompeting,
    loading: edits.isPending,
    storageError: edits.isError || writeFailed,
    resetEditorSession: () => { editorSession.current = undefined },
    saveDraft: useCallback((values: BibleNoteValues, baseline?: BibleNoteValues) => write(values, false, baseline), [write]),
    submit: useCallback((values: BibleNoteValues, baseline?: BibleNoteValues) => write(values, true, baseline), [write]),
  }
}

export function useSyncBibleNoteEdits() {
  const { data, update, updateEdits } = useBibleNoteEdits()
  const account = useBibleNoteAccount()
  const client = useQueryClient()
  const pending = Object.values(data ?? {}).flatMap((edit) =>
    edit.queued && !edit.needsAttention && !edit.competingSave ? [edit.queued.revision, edit.next?.revision] : [],
  )

  const sync = useCallback(async () => {
    const pb = getPocketBase()
    const stillSignedIn = () => {
      const { authStore, baseURL } = getPocketBase()
      return authStore.isValid && JSON.stringify([baseURL, authStore.record?.id]) === account
    }

    const edits = await accessBibleNoteEdits(account)
    const jobs = Object.entries(edits)
    for (const [id, edit] of jobs) {
      if (!navigator.onLine || !stillSignedIn()) break
      if (!edit.queued || edit.needsAttention || edit.competingSave) continue

      const attempt = await update(id, (latest) => {
        if (!latest?.queued || latest.needsAttention || latest.competingSave || latest.queued.attempted) return latest
        return { ...latest, queued: { ...latest.queued, attempted: true } }
      })
      const queued = attempt?.queued
      if (!queued || attempt.needsAttention || attempt.competingSave || !stillSignedIn()) continue

      const requestOptions = (signal: AbortSignal) => {
        if (!stillSignedIn() || !navigator.onLine) throw new ClientResponseError({ status: 0 })
        return { requestKey: null, signal }
      }
      const { title, date, verse_refs, content } = queued.values
      let note: BibleNote
      if (queued.create) {
        const transport = bibleNoteCreateTransport<BibleNote>({
          send: (path, options) => withRequestTimeout(undefined, 10_000, signal =>
            pb.send(path, { ...options, ...requestOptions(signal) })),
        })
        const result = await syncBibleNoteCreate<BibleNote>(queued, transport)
        if (result.status !== 'synced') {
          if (result.status === 'conflict') {
            const server = result.server
            if (id === server.id) {
              await update(id, (latest) => latest?.queued?.revision === queued.revision
                ? {
                  ...latest,
                  base: server,
                  queued: { ...latest.queued, attempted: true },
                  needsAttention: true,
                  conflict: { token: crypto.randomUUID(), server },
                }
                : latest)
            } else {
              await updateEdits((all) => recordBibleNoteCreateConflict(all, id, queued.revision, server))
            }
            await rememberBibleNote(client, account, attempt.originalMissing ? server.id : id, server)
          } else if (result.status === 'deleted') {
            await update(id, (latest) => latest?.queued?.revision === queued.revision
              ? {
                ...latest,
                queued: { ...latest.queued, attempted: true },
                needsAttention: true,
                conflict: { token: crypto.randomUUID(), server: null },
              }
              : latest)
          } else if (result.status !== 'waiting') {
            await update(id, (latest) => latest?.queued?.revision === queued.revision
              ? { ...latest, queued: { ...latest.queued, attempted: result.status !== 'rejected' }, needsAttention: true }
              : latest)
          }
          continue
        }
        note = result.note
      } else {
        try {
          note = await withRequestTimeout(undefined, 10_000, signal => pb.send<BibleNote>(`/api/bible-notes/${encodeURIComponent(id)}/offline-save`, {
            ...requestOptions(signal),
            method: 'PATCH',
            body: { base: attempt.base, values: { title, date, verse_refs, content }, revision: queued.revision },
          }))
        } catch (error) {
          if (error instanceof ClientResponseError && error.status &&
            ![401, 408, 429].includes(error.status) && error.status < 500) {
            const missing = error.response.code === 'bible_note_missing'
            const server = error.response.code === 'bible_note_changed'
              ? error.response.data?.note as BibleNote | undefined
              : error.response.code === 'bible_note_deleted' || missing ? null : undefined
            await update(id, (latest) => {
              if (latest?.queued?.revision !== queued.revision) return latest
              const rejected = error.status === 400 || error.status === 422
              return {
                ...latest,
                queued: { ...latest.queued, attempted: !rejected },
                needsAttention: true,
                conflict: server === undefined ? undefined : { token: crypto.randomUUID(), server, missing },
              }
            })
          }
          continue
        }
      }

      const acknowledged = await acknowledgeBibleNoteEdit(account, id, queued.revision, note)
      client.setQueryData(['bible-note-edits', account], acknowledged.edits)
      if (acknowledged.library !== undefined) {
        client.setQueryData(bibleNoteLibraryKey(account), acknowledged.library)
        showBibleNote(client, account, note)
        void client.invalidateQueries({ queryKey: ['bible-notes'] })
      }
    }
  }, [account, client, update, updateEdits])
  useSyncQueue(account, 'edits', pending, sync)
}

export async function forgetDeletedBibleNote(client: QueryClient, account: string, id: string) {
  const listKey = ['bible-notes', account]
  await client.cancelQueries({ queryKey: listKey })
  await client.cancelQueries({ queryKey: ['bible-note', account, id] })
  const { library, edits } = await recordBibleNoteDeletion(account, id)
  if (library !== undefined) client.setQueryData(bibleNoteLibraryKey(account), library)
  if (edits) client.setQueryData(['bible-note-edits', account], edits)
  client.removeQueries({ queryKey: ['bible-note', account, id] })
  client.setQueriesData<{ items: BibleNote[]; totalItems: number }>({ queryKey: listKey }, (current) => current && ({
    ...current,
    items: current.items.filter((note) => note.id !== id),
    totalItems: current.totalItems - Number(current.items.some((note) => note.id === id)),
  }))
  void client.invalidateQueries({ queryKey: listKey })
}

export async function rememberBibleNote(client: QueryClient, account: string, previousId: string, note: BibleNote | null) {
  const { library } = await rememberBibleNoteInLibrary(account, previousId, note)
  if (library !== undefined) client.setQueryData(bibleNoteLibraryKey(account), library)
  if (note && library !== undefined) showBibleNote(client, account, note)
  if (!note) client.removeQueries({ queryKey: ['bible-note', account, previousId] })
}

function showBibleNote(client: QueryClient, account: string, note: BibleNote) {
  client.setQueryData<BibleNote>(['bible-note', account, note.id], (current) =>
    current && current.updated_at > note.updated_at ? current : note,
  )
}
