'use client'

import { useSyncQueue } from './use-sync-queue'
import { useCallback, useRef, useState } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { createBibleNote, getBibleNote, getPocketBase } from '@bible-notes/pocketbase-client'
import type { BibleNote } from '@bible-notes/shared'
import { ClientResponseError } from 'pocketbase'
import { acknowledgeBibleNoteEdit, accessBibleNoteEdits, accessBibleNoteLibrary, type BibleNoteEdit, type BibleNoteEdits } from '@/lib/offline-bible-note-storage'
import { createBibleNoteId, syncBibleNoteCreate, type BibleNoteValues } from '@/lib/offline-bible-note-sync'
import {
  mergeCreateConflict,
  resolveBibleNoteConflict,
  resolveCompetingBibleNoteSave,
  sameBibleNoteValues,
  type BibleNoteConflictChoice,
  type CompetingBibleNoteSaveChoice,
} from '@/lib/bible-note-conflict'
import { updateLibraryNote } from '@/lib/offline-bible-note-library'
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
  })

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

  const write = useCallback(async (values: BibleNoteValues, submit: boolean) => {
    if (!note) return false
    const session = editorSession.current ??= crypto.randomUUID()
    try {
      await update(note.id, (previous) => {
        const base = previous?.syncedSession === session && previous.base.updated_at > note.updated_at
          ? previous.base : note
        if (submit && previous?.competingSave) return previous
        if (submit && previous?.queued?.attempted && !previous.needsAttention) {
          return {
            ...previous, draft: undefined, draftBase: undefined, draftSession: undefined,
            next: { id: previous.queued.id, values, session, base, revision: crypto.randomUUID() },
          }
        }
        if (!submit || previous?.queued?.attempted) {
          if (previous?.queued && sameBibleNoteValues((previous.next ?? previous.queued).values, values)) {
            return previous.draftSession === session
              ? { ...previous, draft: undefined, draftBase: undefined, draftSession: undefined }
              : previous
          }
          return { ...previous ?? { base }, draft: values, draftBase: base, draftSession: session }
        }
        const create = previous?.originalDeleted
        return {
          base,
          originalDeleted: create,
          replacementId: previous?.replacementId,
          queued: { id: create ? previous?.queued?.id ?? createBibleNoteId() : note.id, values, revision: crypto.randomUUID(), session, create },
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
      if (result.originalDeleted || choice.kind === 'keep-server') {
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
    saveDraft: useCallback((values: BibleNoteValues) => write(values, false), [write]),
    submit: useCallback((values: BibleNoteValues) => write(values, true), [write]),
  }
}

export function useSyncBibleNoteEdits() {
  const { data, update, updateEdits } = useBibleNoteEdits()
  const account = useBibleNoteAccount()
  const client = useQueryClient()
  const pending = Object.values(data ?? {}).flatMap((edit) =>
    edit.queued && !edit.needsAttention && !edit.competingSave ? [edit.queued.revision, edit.next?.revision] : [],
  ).join(',')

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

      const requestOptions = () => {
        if (!stillSignedIn() || !navigator.onLine) throw new ClientResponseError({ status: 0 })
        return { requestKey: null, signal: AbortSignal.timeout?.(10_000) }
      }
      const { title, date, verse_refs, content } = queued.values
      let note: BibleNote
      if (queued.create) {
        const result = await syncBibleNoteCreate<BibleNote>(queued, {
          create: (values) => createBibleNote(values, requestOptions()),
          get: (noteId) => getBibleNote(noteId, requestOptions()),
        })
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
              await updateEdits((all) => {
                const latest = all[id]
                if (latest?.queued?.revision !== queued.revision) return all
                const existing = all[server.id]
                const deleted: BibleNoteEdit = { base: latest.base, originalDeleted: true, replacementId: server.id }
                const conflictEdit: BibleNoteEdit = {
                  base: server,
                  queued: { ...latest.queued, id: server.id, attempted: true, create: true },
                  ...(latest.next ? { next: { ...latest.next, id: server.id, base: server } } : {}),
                  ...(latest.draft ? { draft: latest.draft, draftBase: server, draftSession: latest.draftSession } : {}),
                  needsAttention: true,
                  conflict: { token: crypto.randomUUID(), server },
                }
                return {
                  ...all,
                  [id]: existing?.draft && latest.draft
                    ? { ...deleted, draft: latest.draft, draftBase: latest.draftBase, draftSession: latest.draftSession }
                    : deleted,
                  [server.id]: mergeCreateConflict(existing, conflictEdit),
                }
              })
            }
            await rememberBibleNote(client, account, id, server)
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
          note = await pb.send<BibleNote>(`/api/bible-notes/${encodeURIComponent(id)}/offline-save`, {
            ...requestOptions(),
            method: 'PATCH',
            body: { base: attempt.base, values: { title, date, verse_refs, content }, revision: queued.revision },
          })
        } catch (error) {
          if (error instanceof ClientResponseError && error.status &&
            ![401, 408, 429].includes(error.status) && error.status < 500) {
            const server = error.response.code === 'bible_note_changed'
              ? error.response.data?.note as BibleNote | undefined
              : error.response.code === 'bible_note_deleted' ? null : undefined
            await update(id, (latest) => {
              if (latest?.queued?.revision !== queued.revision) return latest
              const rejected = error.status === 400 || error.status === 422
              return {
                ...latest,
                queued: { ...latest.queued, attempted: !rejected },
                needsAttention: true,
                conflict: server === undefined ? undefined : { token: crypto.randomUUID(), server },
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

async function rememberBibleNote(client: QueryClient, account: string, previousId: string, note: BibleNote | null) {
  const snapshot = await accessBibleNoteLibrary(account, (notes) => updateLibraryNote(notes, previousId, note))
  client.setQueryData(bibleNoteLibraryKey(account), snapshot)
  if (note) showBibleNote(client, account, note)
}

function showBibleNote(client: QueryClient, account: string, note: BibleNote) {
  client.setQueryData<BibleNote>(['bible-note', account, note.id], (current) =>
    current && current.updated_at > note.updated_at ? current : note,
  )
}
