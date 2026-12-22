'use client'

import { useCallback, useRef, useState, useSyncExternalStore } from 'react'
import Link, { openNotePage } from '@/components/navigation/offline-link'
import { useRouter } from 'next/navigation'
import { format } from 'date-fns'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useBibleNoteEdit, useBibleNoteEdits } from '@/hooks/use-bible-note-edits'
import BibleNoteConflict from '@/components/forms/bible-note-conflict'
import BibleNoteForm, { type BibleNoteDraftControl } from '@/components/forms/bible-note-form'
import { useBibleNoteSync } from '@/components/providers/bible-note-sync-provider'
import type { BibleNoteValues } from '@/lib/offline-bible-note-sync'
import { bibleCreationSaveState, type BibleNoteConflictChoice } from '@/lib/bible-note-conflict'
import { createBibleNoteConflictChoice } from '@/lib/bible-note-conflict-choice'

function subscribeHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange)
  return () => window.removeEventListener('hashchange', onChange)
}

export default function NewBibleNotePage() {
  const sync = useBibleNoteSync()
  const target = useSyncExternalStore(subscribeHash, () => window.location.hash, () => '')
  if (!sync) return <Link href="/login?redirect=/bible-notes/new">Sign in to write a Bible Note</Link>
  if (!sync.creations) {
    return sync.storageError
      ? <p role="alert">Couldn&apos;t open local note storage. Reload the page to try again.</p>
      : <p role="status">Opening note editor…</p>
  }
  return <NewBibleNoteEditor key={target} target={target} sync={sync} />
}

function NewBibleNoteEditor({ target, sync }: { target: string; sync: NonNullable<ReturnType<typeof useBibleNoteSync>> }) {
  const router = useRouter()
  const edits = useBibleNoteEdits()
  const [writer] = useState(() => crypto.randomUUID())
  const [creationId, setCreationId] = useState(() => {
    const requested = /^#draft=([a-z0-9-]+)$/i.exec(target)?.[1]
    if (requested && sync.creations?.[requested]) return requested
    if (target !== '#new') {
      const recent = Object.entries(sync.creations ?? {}).reverse()
      const unfinished = recent.find(([, entry]) => entry.draft || entry.queued || entry.conflictId)
      if (unfinished || recent[0]) return (unfinished ?? recent[0])[0]
    }
    return writer
  })
  const [forked, setForked] = useState(false)
  const reviewedRecord = useRef({
    id: creationId, epoch: sync.creations?.[creationId]?.writerEpoch,
  })
  const [resolving, setResolving] = useState(false)
  const draftControl = useRef<BibleNoteDraftControl>(null)
  const creation = sync.creations?.[creationId] ?? {}
  const conflictId = creation.conflictId
  const conflictEdit = conflictId ? edits.data?.[conflictId] : undefined
  const editSync = useBibleNoteEdit(conflictEdit?.base)
  const { write } = sync
  const reviewedSaveState = bibleCreationSaveState(creation)
  const writeRecord = useCallback(async (values: BibleNoteValues, submit: boolean) => {
    const { id, epoch } = reviewedRecord.current
    const result = await write(id, writer, epoch, values, submit, conflictId, submit ? reviewedSaveState : undefined)
    if (!result) return false
    reviewedRecord.current = { id: result.creationId, epoch: result.creation.writerEpoch }
    if (result.forked) {
      setCreationId(result.creationId)
      setForked(true)
    }
    return result.accepted
  }, [conflictId, reviewedSaveState, write, writer])
  const saveDraft = useCallback((values: BibleNoteValues) => writeRecord(values, false), [writeRecord])
  const submit = useCallback((values: BibleNoteValues) => writeRecord(values, true), [writeRecord])

  if (conflictId && edits.isPending) return <p role="status">Opening note editor…</p>
  const edit = creation.syncedId ? edits.data?.[creation.syncedId] : undefined
  const competingId = conflictEdit?.competingSave || edit?.competingSave ? conflictId ?? creation.syncedId : undefined
  const followUp = creation.followUpRevision && edit?.queued?.revision === creation.followUpRevision ? edit : undefined
  const conflict = conflictEdit?.conflict
  const savedId = creation.syncedId ?? (conflictEdit && !conflict ? conflictEdit.replacementId ?? (conflictEdit.originalDeleted ? undefined : conflictId) : undefined)
  const separateDraft = !!(creation.draft && conflictEdit?.draft)
  const resolvedValues = conflictEdit?.draft ?? conflictEdit?.next?.values ?? conflictEdit?.queued?.values

  const leave = async (path: string) => {
    if (await draftControl.current?.flushDraft() === false) return
    openNotePage(path, router.push)
  }

  const choose = async (kind: BibleNoteConflictChoice['kind']) => {
    const token = conflictEdit?.conflict?.token
    if (!token || resolving) return
    setResolving(true)
    try {
      if (await draftControl.current?.flushDraft() === false) return
      const choice = createBibleNoteConflictChoice(kind)
      await editSync.resolve(token, choice)
    } finally {
      setResolving(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Button variant="ghost" size="icon" aria-label="Back to notes" onClick={() => { void leave('/bible-notes') }}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div>
          <h2 className="text-2xl font-semibold">New Bible Note</h2>
          <p className="text-muted-foreground">Record your Bible study insights</p>
        </div>
      </div>

      {forked && <p role="status">The original changed while you were editing. Your text is in a separate draft on this device.</p>}
      {competingId && (
        <Button variant="outline" onClick={() => { void leave(`/bible-notes/${competingId}`) }}>
          Review competing saves
        </Button>
      )}
      {conflict && conflictEdit?.queued && !competingId && (
        <div className="space-y-3">
          <BibleNoteConflict
            queued={(conflictEdit.next ?? conflictEdit.queued).values}
            server={conflict.server}
          missing={conflict.missing}
            resolving={resolving}
            choose={(kind) => { void choose(kind) }}
          />
          {editSync.storageError && (
            <p role="alert" className="text-sm text-destructive">
              Couldn&apos;t save your choice on this device. Try again.
            </p>
          )}
        </div>
      )}

      {separateDraft && (
        <p role="status">This editor has a separate local draft. The other local draft is on the <Link
          className="underline" href={`/bible-notes/${conflictId}`}>original note</Link>.</p>
      )}
      <details open={!conflict}>
        <summary hidden={!conflict} className="mb-3 min-h-11 cursor-pointer rounded-md border border-border bg-card px-4 py-3 text-sm font-medium">
          Note editor
        </summary>
        <BibleNoteForm
          initialValues={creation.draft ?? creation.next?.values ?? creation.queued?.values ?? followUp?.queued?.values ?? resolvedValues ?? {
            title: '', date: format(new Date(), 'yyyy-MM-dd'), content: '', verse_refs: [], verseInput: '',
          }}
          submit={submit}
          draftControl={draftControl}
          saveDraftImmediately={!!creation.queued || !!creation.syncedId || !!conflict}
          resolving={resolving}
          saveDraft={conflict && !separateDraft ? editSync.saveDraft : saveDraft}
          hasDraft={!!creation.draft || (!creation.syncedId && !!conflictEdit?.draft)}
          queued={!!creation.queued || !!followUp?.queued || !!conflictEdit?.queued}
          saveBlocked={!!competingId || !!conflict || (!!creation.queued?.attempted && !!creation.needsAttention)}
          synced={!!creation.syncedId || (!!conflictEdit && !conflict && !conflictEdit.queued && !conflictEdit.originalDeleted)}
          needsAttention={!!creation.needsAttention || !!followUp?.needsAttention || !!conflictEdit?.needsAttention}
          storageError={sync.storageError || editSync.storageError}
          submitLabel={savedId ? 'Save as New Note' : 'Save Note'}
          navigate={leave}
          savedHref={savedId ? `/bible-notes/${savedId}` : undefined}
          conflictActive={!!conflict}
        />
      </details>
    </div>
  )
}
