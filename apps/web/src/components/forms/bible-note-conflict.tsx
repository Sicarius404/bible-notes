'use client'

import { useId } from 'react'
import type { BibleNote } from '@bible-notes/shared'
import HtmlContent from '@/components/content/html-content'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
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
  const title = useId()
  return (
    <section aria-labelledby={title}>
      <Card className="border-primary/40">
        <CardHeader>
          <CardTitle id={title}>{server ? 'Resolve sync conflict' : 'Bible Note deleted on another device'}</CardTitle>
          <p role="status" className="text-sm text-muted-foreground">Needs attention</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className={server ? 'grid gap-4 md:grid-cols-2' : undefined}>
            <Version heading="Queued save" note={queued} />
            {server && <Version heading="Server version" note={server} />}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={resolving} onClick={() => choose(server ? 'keep-local' : 'save-as-new')}>
              {server ? 'Keep local version' : 'Save as a new note'}
            </Button>
            <Button type="button" variant="outline" disabled={resolving} onClick={() => choose(server ? 'keep-server' : 'keep-deletion')}>
              {server ? 'Keep server version' : 'Keep deletion'}
            </Button>
          </div>
        </CardContent>
      </Card>
    </section>
  )
}
