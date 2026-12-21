'use client'

import { useState } from 'react'
import Link from '@/components/navigation/offline-link'
import { format } from 'date-fns'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useBibleNoteEdit, useBibleNoteEdits } from '@/hooks/use-bible-note-edits'
import BibleNoteConflict from '@/components/forms/bible-note-conflict'
import BibleNoteForm from '@/components/forms/bible-note-form'
import { useBibleNoteSync } from '@/components/providers/bible-note-sync-provider'
import { createBibleNoteId } from '@/lib/offline-bible-note-sync'
import type { BibleNoteConflictChoice } from '@/lib/bible-note-conflict'

export default function NewBibleNotePage() {
  const sync = useBibleNoteSync()
  const edits = useBibleNoteEdits()
  const [resolving, setResolving] = useState(false)
  const conflictId = sync?.creation?.conflictId
  const conflictEdit = conflictId ? edits.data?.[conflictId] : undefined
  const editSync = useBibleNoteEdit(conflictEdit?.base)

  if (!sync) return <Link href="/login?redirect=/bible-notes/new">Sign in to write a Bible Note</Link>
  if (!sync.creation || (conflictId && edits.isPending)) {
    return sync.storageError
      ? <p role="alert">Couldn&apos;t open local note storage. Reload the page to try again.</p>
      : <p role="status">Opening note editor…</p>
  }

  const { creation } = sync
  const edit = creation.syncedId ? edits.data?.[creation.syncedId] : undefined
  if (conflictEdit?.competingSave || edit?.competingSave) {
    return <Link className="text-primary underline" href={`/bible-notes/${conflictId ?? creation.syncedId}`}>
      Review competing saves
    </Link>
  }
  const followUp = creation.followUpRevision && edit?.queued?.revision === creation.followUpRevision ? edit : undefined
  const conflict = conflictEdit?.conflict
  const savedId = creation.syncedId ?? (conflictEdit && !conflict ? conflictEdit.replacementId ?? (conflictEdit.originalDeleted ? undefined : conflictId) : undefined)
  const resolvedValues = conflictEdit?.draft ?? conflictEdit?.next?.values ?? conflictEdit?.queued?.values

  const choose = async (kind: BibleNoteConflictChoice['kind']) => {
    const token = conflictEdit?.conflict?.token
    if (!token || resolving) return
    setResolving(true)
    try {
      const choice: BibleNoteConflictChoice = kind === 'save-as-new'
        ? { kind, id: createBibleNoteId(), revision: crypto.randomUUID() }
        : kind === 'keep-local' ? { kind, revision: crypto.randomUUID() } : { kind }
      await editSync.resolve(token, choice)
    } finally {
      setResolving(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Link href="/bible-notes">
          <Button variant="ghost" size="icon">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div>
          <h2 className="text-2xl font-semibold">New Bible Note</h2>
          <p className="text-muted-foreground">Record your Bible study insights</p>
        </div>
      </div>

      {conflict && conflictEdit.queued && (
        <div className="space-y-3">
          <BibleNoteConflict
            queued={(conflictEdit.next ?? conflictEdit.queued).values}
            server={conflict.server}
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

      <details open={!conflict}>
        <summary hidden={!conflict} className="mb-3 min-h-11 cursor-pointer rounded-md border border-border bg-card px-4 py-3 text-sm font-medium">
          Note editor
        </summary>
        <BibleNoteForm
          initialValues={creation.draft ?? creation.next?.values ?? creation.queued?.values ?? followUp?.queued?.values ?? resolvedValues ?? {
            title: '', date: format(new Date(), 'yyyy-MM-dd'), content: '', verse_refs: [], verseInput: '',
          }}
          saveDraft={sync.saveDraft}
          submit={sync.submit}
          hasDraft={!!creation.draft || (!creation.syncedId && !!conflictEdit?.draft)}
          queued={!!creation.queued || !!followUp?.queued || !!conflictEdit?.queued}
          saveBlocked={!!conflict || (!!creation.queued?.attempted && !!creation.needsAttention)}
          synced={!!creation.syncedId || (!!conflictEdit && !conflict && !conflictEdit.queued && !conflictEdit.originalDeleted)}
          needsAttention={!!creation.needsAttention || !!followUp?.needsAttention || !!conflictEdit?.needsAttention}
          storageError={sync.storageError || editSync.storageError}
          submitLabel={savedId ? 'Save as New Note' : 'Save Note'}
          savedHref={savedId ? `/bible-notes/${savedId}` : undefined}
          conflictActive={!!conflict}
        />
      </details>
    </div>
  )
}
