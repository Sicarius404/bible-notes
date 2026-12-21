'use client'

import type { BibleNote } from '@bible-notes/shared'
import HtmlContent from '@/components/content/html-content'
import NoteConflict, { ConflictPanel } from './note-conflict'
import type { BibleNoteValues } from '@/lib/offline-bible-note-sync'
import type { BibleNoteConflictChoice, CompetingBibleNoteSaveChoice } from '@/lib/bible-note-conflict'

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

export function CompetingBibleNoteSaves({
  existing, existingQueued, incoming, resolving, choose,
}: {
  existing: NoteVersion
  existingQueued: boolean
  incoming: BibleNoteValues
  resolving: boolean
  choose: (choice: CompetingBibleNoteSaveChoice['kind']) => void
}) {
  return <ConflictPanel
    heading={existingQueued ? 'Choose which queued save to keep' : 'Review incoming queued save'}
    local={<Version heading={existingQueued ? 'Existing queued save' : 'Confirmed version'} note={existing} />}
    other={<Version heading="Incoming queued save" note={incoming} />}
    resolving={resolving}
    first={{ label: existingQueued ? 'Keep existing queued save' : 'Keep confirmed version', select: () => choose('keep-existing') }}
    second={{ label: 'Keep incoming queued save', select: () => choose('keep-incoming') }}
  />
}
