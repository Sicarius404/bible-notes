'use client'

import Link from '@/components/navigation/offline-link'
import { format } from 'date-fns'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import BibleNoteForm from '@/components/forms/bible-note-form'
import { useBibleNoteSync } from '@/components/providers/bible-note-sync-provider'

export default function NewBibleNotePage() {
  const sync = useBibleNoteSync()
  if (!sync) return <Link href="/login?redirect=/bible-notes/new">Sign in to write a Bible Note</Link>
  if (!sync.creation) {
    return sync.storageError
      ? <p role="alert">Couldn&apos;t open local note storage. Reload the page to try again.</p>
      : <p role="status">Opening note editor…</p>
  }

  const { creation } = sync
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

      <BibleNoteForm
        initialValues={creation.draft ?? creation.queued?.values ?? {
          title: '', date: format(new Date(), 'yyyy-MM-dd'), content: '', verse_refs: [], verseInput: '',
        }}
        saveDraft={sync.saveDraft}
        submit={sync.submit}
        hasDraft={!!creation.draft}
        queued={!!creation.queued}
        attempted={!!creation.queued?.attempted}
        synced={!!creation.syncedId}
        needsAttention={!!creation.needsAttention}
        storageError={sync.storageError}
        submitLabel={creation.syncedId ? 'Save as New Note' : 'Save Note'}
        savedHref={creation.syncedId ? `/bible-notes/${creation.syncedId}` : undefined}
      />
    </div>
  )
}
