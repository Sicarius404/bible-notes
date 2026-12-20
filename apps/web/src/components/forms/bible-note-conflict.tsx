'use client'

import type { BibleNote } from '@bible-notes/shared'
import HtmlContent from '@/components/content/html-content'
import NoteConflict from './note-conflict'
import type { BibleNoteValues } from '@/lib/offline-bible-note-sync'
import type { BibleNoteConflictChoice } from '@/lib/bible-note-conflict'

type NoteVersion = Pick<BibleNote, 'title' | 'date' | 'content' | 'verse_refs'>

function Version({ heading, note }: { heading: string; note: NoteVersion }) {
  return (
    <article className="min-w-0 space-y-3 rounded-md border border-border bg-muted/30 p-3 md:p-4">
      <h4 className="font-semibold">{heading}</h4>
      <div>
        <p className="break-words font-medium">{note.title}</p>
        <time dateTime={note.date.slice(0, 10)} className="text-sm text-muted-foreground">
          {note.date.slice(0, 10)}
        </time>
      </div>
      {note.verse_refs.length > 0 && <p className="text-sm">{note.verse_refs.join(', ')}</p>}
      <HtmlContent html={note.content} />
    </article>
  )
}

export default function BibleNoteConflict({
  queued, server, resolving, choose,
}: {
  queued: BibleNoteValues
  server: BibleNote | null
  resolving: boolean
  choose: (choice: BibleNoteConflictChoice['kind']) => void
}) {
  return <NoteConflict
    local={<Version heading="Queued save" note={queued} />}
    server={server && <Version heading="Server version" note={server} />}
    deletedTitle="Bible Note deleted on another device"
    resolving={resolving}
    choose={choose}
  />
}
