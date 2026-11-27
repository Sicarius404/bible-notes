'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getPocketBase } from '@bible-notes/pocketbase-client'
import type { BibleNote } from '@bible-notes/shared'
import { ClientResponseError } from 'pocketbase'
import { accessBibleNoteEdits, accessBibleNoteLibrary, type BibleNoteEdit } from '@/lib/offline-bible-note-storage'
import type { BibleNoteValues } from '@/lib/offline-bible-note-sync'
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

  const update = useCallback(async (id: string, change: (edit?: BibleNoteEdit) => BibleNoteEdit | undefined) => {
    const edits = await accessBibleNoteEdits(account, (current) => {
      const next = change(current[id])
      return next ? { ...current, [id]: next } : current
    })
    client.setQueryData(['bible-note-edits', account], edits)
    return edits[id]
  }, [account, client])

  return { ...query, update }
}

export function useBibleNoteEdit(note: BibleNote | undefined) {
  const edits = useBibleNoteEdits()
  const { update } = edits
  const [writeFailed, setWriteFailed] = useState(false)
  const editorSession = useRef<string | undefined>(undefined)

  const write = useCallback(async (values: BibleNoteValues, submit: boolean) => {
    if (!note) return
    const session = editorSession.current ??= crypto.randomUUID()
    try {
      await update(note.id, (previous) => {
        const base = previous?.syncedSession === session && previous.base.updated_at > note.updated_at
          ? previous.base : note
        if (!submit || previous?.queued?.attempted) {
          return { ...previous ?? { base }, draft: values, draftBase: base, draftSession: session }
        }
        return { base, queued: { id: note.id, values, revision: crypto.randomUUID(), session } }
      })
      setWriteFailed(false)
    } catch {
      setWriteFailed(true)
    }
  }, [note, update])

  return {
    edit: note && edits.data?.[note.id],
    loading: edits.isPending,
    storageError: edits.isError || writeFailed,
    saveDraft: useCallback((values: BibleNoteValues) => write(values, false), [write]),
    submit: useCallback((values: BibleNoteValues) => write(values, true), [write]),
  }
}

export function useSyncBibleNoteEdits() {
  const { data, update } = useBibleNoteEdits()
  const account = useBibleNoteAccount()
  const online = useOnline()
  const client = useQueryClient()
  const active = useRef(new Set<string>())
  const pending = Object.values(data ?? {}).some((edit) => edit.queued && !edit.needsAttention)

  useEffect(() => {
    if (!pending || !online || !account) return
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

          const { title, date, verse_refs, content } = queued.values
          let note: BibleNote
          try {
            note = await pb.send<BibleNote>(`/api/bible-notes/${encodeURIComponent(id)}/offline-save`, {
              method: 'PATCH',
              body: { base: attempt.base, values: { title, date, verse_refs, content } },
              requestKey: null,
              signal: AbortSignal.timeout?.(10_000),
            })
          } catch (error) {
            const status = error instanceof ClientResponseError ? error.status : 0
            if (status && ![401, 408, 429].includes(status) && status < 500) {
              await update(id, (latest) => {
                if (latest?.queued?.revision !== queued.revision) return latest
                const rejected = status === 400 || status === 422
                return { ...latest, queued: { ...latest.queued, attempted: !rejected }, needsAttention: true }
              })
            }
            continue
          }

          const snapshot = await accessBibleNoteLibrary(account, (notes) =>
            notes?.map((item) => item.id === id && item.updated_at <= note.updated_at ? note : item) ?? null,
          )
          client.setQueryData(bibleNoteLibraryKey(account), snapshot)
          client.setQueryData(['bible-note', account, id], note)
          await update(id, (latest) => latest?.queued?.revision === queued.revision
            ? {
              base: note,
              draft: latest.draft,
              draftBase: latest.draftSession === queued.session ? note : latest.draftBase,
              draftSession: latest.draftSession,
              syncedSession: queued.session,
            }
            : latest)
          void client.invalidateQueries({ queryKey: ['bible-notes'] })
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
  }, [account, client, data, online, pending, update])
}
