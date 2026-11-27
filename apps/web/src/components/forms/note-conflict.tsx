'use client'

import { useId, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import type { BibleNoteConflictChoice } from '@/lib/bible-note-conflict'

export default function NoteConflict({ local, server, deletedTitle, resolving, choose }: {
  local: ReactNode
  server?: ReactNode
  deletedTitle: string
  resolving?: boolean
  choose: (choice: BibleNoteConflictChoice['kind']) => void
}) {
  const title = useId()
  return (
    <section aria-labelledby={title}>
      <Card className="border-primary/40">
        <CardHeader>
          <CardTitle id={title}>{server ? 'Resolve sync conflict' : deletedTitle}</CardTitle>
          <p role="status" className="text-sm text-muted-foreground">Needs attention</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className={server ? 'grid gap-4 md:grid-cols-2' : undefined}>
            {local}
            {server}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={resolving}
              onClick={() => choose(server ? 'keep-local' : 'save-as-new')}>
              {server ? 'Keep local version' : 'Save as a new note'}
            </Button>
            <Button type="button" variant="outline" disabled={resolving}
              onClick={() => choose(server ? 'keep-server' : 'keep-deletion')}>
              {server ? 'Keep server version' : 'Keep deletion'}
            </Button>
          </div>
        </CardContent>
      </Card>
    </section>
  )
}
