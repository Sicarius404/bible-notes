'use client'

import { use, useState, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { format, parseISO } from 'date-fns'
import { getBibleNote, deleteBibleNote } from '@bible-notes/pocketbase-client'
import { verseToUrl, toDateInputValue, type BibleNote } from '@bible-notes/shared'
import BibleNoteForm from '@/components/forms/bible-note-form'
import DeleteDialog from '@/components/delete-dialog'
import HtmlContent from '@/components/content/html-content'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Pencil, Trash2, ArrowLeft, ExternalLink } from 'lucide-react'
import { useBibleNoteAccount, useBibleNoteLibrary, useOnline } from '@/hooks/use-bible-note-library'
import { useBibleNoteEdit, useBibleNoteEdits } from '@/hooks/use-bible-note-edits'
import Link from 'next/link'

function subscribeToDocumentPath() {
  return () => {}
}

export default function BibleNotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const documentId = useSyncExternalStore(
    subscribeToDocumentPath,
    () => /^\/bible-notes\/([a-z0-9]{15})$/.exec(window.location.pathname)?.[1] ?? '',
    () => '',
  )
  // When the service worker returns the shared detail shell, its original URL
  // still identifies the requested note in the address bar.
  const noteId = id === 'offline' ? documentId : id
  return noteId && <BibleNoteDetail key={noteId} id={noteId} />
}

function BibleNoteDetail({ id }: { id: string }) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const account = useBibleNoteAccount()
  const online = useOnline()
  const library = useBibleNoteLibrary()
  const edits = useBibleNoteEdits()
  const [editing, setEditing] = useState<BibleNote>()
  const [editorClosed, setEditorClosed] = useState(false)
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)

  const remote = useQuery({
    queryKey: ['bible-note', account, id],
    queryFn: () => getBibleNote(id),
    enabled: !!account && online,
  })
  const localEdit = edits.data?.[id]
  const downloaded = library.notes?.find((note) => note.id === id)
  const note = (online ? remote.data : undefined) ?? downloaded ?? localEdit?.base
  const localWork = !!(localEdit?.queued || localEdit?.draft)
  const recoveredBase = localEdit?.draftBase ?? localEdit?.base
  if (!editing && !editorClosed && localWork && recoveredBase) setEditing(recoveredBase)
  const base = editing ?? (localWork ? recoveredBase : note)
  const isEditing = !editorClosed && !!(editing || localWork)
  const sync = useBibleNoteEdit(base)

  const deleteMutation = useMutation({
    mutationFn: () => deleteBibleNote(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['bible-notes'] })
      router.push('/bible-notes')
    },
  })

  if (!note) {
    if (library.loading || edits.isLoading || (online && remote.isLoading)) {
      return <p role="status">Opening Bible Note…</p>
    }
    return (
      <div className="space-y-4">
        <h2 className="text-2xl font-semibold">Note Not Found</h2>
        <Link href="/bible-notes" className="text-primary underline">Back to Notes</Link>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <Button asChild variant="ghost" size="icon">
            <Link href="/bible-notes" aria-label="Back to notes"><ArrowLeft className="h-4 w-4" /></Link>
          </Button>
          <div>
            <h2 className="text-2xl font-semibold">{isEditing ? 'Edit Note' : note.title}</h2>
            {!isEditing && (
              <p className="text-muted-foreground text-sm">
                {format(parseISO(note.date), 'MMMM d, yyyy')} &middot; {note.verse_refs.length} verse{note.verse_refs.length !== 1 ? 's' : ''} referenced
              </p>
            )}
          </div>
        </div>
        {!isEditing && (
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => {
              setEditing(localWork ? recoveredBase : note)
              setEditorClosed(false)
            }}>
              <Pencil className="h-4 w-4 mr-2" /> Edit
            </Button>
            <Button variant="destructive" disabled={!online} onClick={() => setIsDeleteDialogOpen(true)}>
              <Trash2 className="h-4 w-4 mr-2" /> Delete
            </Button>
          </div>
        )}
      </div>
      {isEditing && base && !sync.loading ? (
        <BibleNoteForm
          initialValues={localEdit?.draft ?? localEdit?.queued?.values ?? {
            title: base.title,
            date: toDateInputValue(base.date),
            content: base.content,
            verse_refs: base.verse_refs,
            verseInput: '',
          }}
          saveDraft={sync.saveDraft}
          submit={sync.submit}
          hasDraft={!!localEdit?.draft}
          queued={!!localEdit?.queued}
          attempted={!!localEdit?.queued?.attempted}
          needsAttention={!!localEdit?.needsAttention}
          synced={!!localEdit?.syncedSession}
          storageError={sync.storageError}
          submitLabel="Save Changes"
          onClose={() => {
            setEditing(undefined)
            setEditorClosed(true)
          }}
        />
      ) : (
        <Card className="shadow-sm border-border/50 bg-card/80 backdrop-blur-sm">
          <CardContent className="p-6 md:p-8 space-y-6">
            {/* Verse Badges */}
            {note.verse_refs.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {note.verse_refs.map((ref) => (
                  <a
                    key={ref}
                    href={verseToUrl(ref)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Badge variant="secondary" className="cursor-pointer hover:bg-primary/10 transition-colors flex items-center gap-1">
                      {ref}
                      <ExternalLink className="h-3 w-3" />
                    </Badge>
                  </a>
                ))}
              </div>
            )}

            {/* Content */}
            <HtmlContent html={note.content} />
          </CardContent>
        </Card>
      )}
      {!isEditing && localEdit && (
        <p role="status" className="text-sm text-muted-foreground">
          {localEdit.needsAttention ? 'Needs attention' : localEdit.queued ? 'Waiting to sync'
            : localEdit.draft ? 'Local draft' : localEdit.syncedSession ? 'Synced' : ''}
        </p>
      )}
      <DeleteDialog
        isOpen={isDeleteDialogOpen}
        title="Delete Bible Note"
        description={`Are you sure you want to delete "${note.title || 'Untitled Note'}"? This action cannot be undone.`}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setIsDeleteDialogOpen(false)}
        isLoading={deleteMutation.isPending}
        error={deleteMutation.isError ? 'Failed to delete note. Please try again.' : null}
      />
    </div>
  )
}
