'use client'

import { useId, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import type { BibleNoteConflictChoice } from '@/lib/bible-note-conflict'

export default function NoteConflict({ local, server, deletedTitle, unavailable, resolving, choose }: {
  local: ReactNode
  server?: ReactNode
  deletedTitle: string
  unavailable?: boolean
  resolving?: boolean
  choose: (choice: BibleNoteConflictChoice['kind']) => void
}) {
  return <ConflictPanel
    heading={server ? 'Resolve sync conflict' : deletedTitle}
    local={local}
    other={server}
    resolving={resolving}
    first={{ label: server ? 'Keep local version' : 'Save as a new note',
      select: () => choose(server ? 'keep-local' : 'save-as-new') }}
    second={{ label: server ? 'Keep server version' : unavailable ? 'Keep draft on this device' : 'Keep deletion',
      select: () => choose(server ? 'keep-server' : 'keep-deletion') }}
  />
}

type Action = { label: string; select: () => void }

export function ConflictPanel({ heading, local, other, resolving, first, second }: {
  heading: string
  local: ReactNode
  other?: ReactNode
  resolving?: boolean
  first: Action
  second: Action
}) {
  const title = useId()
  return (
    <section aria-labelledby={title}>
      <Card className="border-primary/40">
        <CardHeader>
          <CardTitle id={title}>{heading}</CardTitle>
          <p role="status" className="text-sm text-muted-foreground">Needs attention</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className={other ? 'grid gap-4 md:grid-cols-2' : undefined}>
            {local}
            {other}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={resolving} onClick={first.select}>
              {first.label}
            </Button>
            <Button type="button" variant="outline" disabled={resolving} onClick={second.select}>
              {second.label}
            </Button>
          </div>
        </CardContent>
      </Card>
    </section>
  )
}
