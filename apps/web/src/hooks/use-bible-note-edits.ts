'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useAuth } from '@/components/providers/pocketbase-provider'
import { createBibleNote, getBibleNote, getPocketBase } from '@bible-notes/pocketbase-client'
import type { BibleNote } from '@bible-notes/shared'
import { ClientResponseError } from 'pocketbase'
import { acknowledgeBibleNoteEdit, accessBibleNoteEdits, accessBibleNoteLibrary, type BibleNoteEdit, type BibleNoteEdits } from '@/lib/offline-bible-note-storage'
import { createBibleNoteId, syncBibleNoteCreate, type BibleNoteValues } from '@/lib/offline-bible-note-sync'
import { resolveBibleNoteConflict, sameBibleNoteValues, type BibleNoteConflictChoice } from '@/lib/bible-note-conflict'
import { updateLibraryNote } from '@/lib/offline-bible-note-library'
import { bibleNoteLibraryKey, useBibleNoteAccount, useOnline } from './use-bible-note-library'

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

  return { ...query, update }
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
        if (!submit || previous?.queued?.attempted) {
          if (previous?.queued && sameBibleNoteValues(previous.queued.values, values)) {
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

  return {
    resolve,
    loading: edits.isPending,
    storageError: edits.isError || writeFailed,
    resetEditorSession: () => { editorSession.current = undefined },
    saveDraft: useCallback((values: BibleNoteValues) => write(values, false), [write]),
    submit: useCallback((values: BibleNoteValues) => write(values, true), [write]),
  }
}

export function useSyncBibleNoteEdits() {
  const { isAuthenticated } = useAuth()
  const { data, update } = useBibleNoteEdits()
  const account = useBibleNoteAccount()
  const online = useOnline()
  const client = useQueryClient()
  const active = useRef(new Set<string>())
  const pending = Object.values(data ?? {}).some((edit) => edit.queued && !edit.needsAttention)

  useEffect(() => {
    if (!pending || !online || !account || !isAuthenticated) return
    const sync = async () => {
      if (active.current.has(account)) return
      const pb = getPocketBase()
      const stillSignedIn = () => {
        const { authStore, baseURL } = getPocketBase()
        return authStore.isValid && JSON.stringify([baseURL, authStore.record?.id]) === account
      }

      active.current.add(account)
      try {
        const edits = await accessBibleNoteEdits(account)
        for (const [id, edit] of Object.entries(edits)) {
          if (!navigator.onLine || !stillSignedIn()) break
          if (!edit.queued || edit.needsAttention) continue

          const attempt = await update(id, (latest) => {
            if (!latest?.queued || latest.needsAttention) return latest
            return { ...latest, queued: { ...latest.queued, attempted: true } }
          })
          const queued = attempt?.queued
          if (!queued || attempt.needsAttention || !stillSignedIn()) continue

          const requestOptions = () => {
            if (!stillSignedIn() || !navigator.onLine) throw new ClientResponseError({ status: 0 })
            return { requestKey: null, signal: AbortSignal.timeout?.(10_000) }
          }
          const { title, date, verse_refs, content } = queued.values
          let note: BibleNote
          if (queued.create) {
            const response: { note?: BibleNote } = {}
            const result = await syncBibleNoteCreate(queued, {
              create: async (values) => response.note = await createBibleNote(values, requestOptions()),
              get: async (noteId) => response.note = await getBibleNote(noteId, requestOptions()),
            })
            if (result !== 'synced' || !response.note) {
              if (result !== 'waiting') {
                await update(id, (latest) => latest?.queued?.revision === queued.revision
                  ? { ...latest, queued: { ...latest.queued, attempted: result !== 'rejected' }, needsAttention: true }
                  : latest)
              }
              continue
            }
            note = response.note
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
      } finally {
        active.current.delete(account)
      }
    }
    const resume = () => { void sync().catch(() => { /* keep the queued edit for retry */ }) }
    resume()
    window.addEventListener('focus', resume)
    const interval = window.setInterval(resume, 10_000)
    return () => {
      window.removeEventListener('focus', resume)
      window.clearInterval(interval)
    }
  }, [account, client, data, isAuthenticated, online, pending, update])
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
