'use client'

import { withRequestTimeout } from '@/lib/request-timeout'
import { use, useRef, useState, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { format, parseISO } from 'date-fns'
import { getBibleNote, deleteBibleNote } from '@bible-notes/pocketbase-client'
import { verseToUrl, toDateInputValue, type BibleNote } from '@bible-notes/shared'
import BibleNoteForm, { type BibleNoteDraftControl } from '@/components/forms/bible-note-form'
import BibleNoteConflict, { CompetingBibleNoteSaves } from '@/components/forms/bible-note-conflict'
import DeleteDialog from '@/components/delete-dialog'
import HtmlContent from '@/components/content/html-content'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Pencil, Trash2, ArrowLeft, ExternalLink } from 'lucide-react'
import { useBibleNoteAccount, useBibleNoteLibrary, useOnline } from '@/hooks/use-bible-note-library'
import { forgetDeletedBibleNote, useBibleNoteEdit, useBibleNoteEdits } from '@/hooks/use-bible-note-edits'
import { createBibleNoteConflictChoice } from '@/lib/bible-note-conflict-choice'
import type { BibleNoteValues } from '@/lib/offline-bible-note-sync'
import type { BibleNoteConflictChoice, CompetingBibleNoteSaveChoice } from '@/lib/bible-note-conflict'
import { useAuth } from '@/components/providers/pocketbase-provider'
import Link, { openNotePage } from '@/components/navigation/offline-link'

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
  const { isAuthenticated } = useAuth()
  const canUseServer = online && isAuthenticated
  const library = useBibleNoteLibrary()
  const edits = useBibleNoteEdits()
  const [editing, setEditing] = useState<BibleNote>()
  const [editorClosed, setEditorClosed] = useState(false)
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [editorVersion, setEditorVersion] = useState(0)
  const [chosenDraft, setChosenDraft] = useState<BibleNoteValues>()
  const draftControl = useRef<BibleNoteDraftControl>(null)
  const localEdit = edits.data?.[id]
  const conflict = localEdit?.conflict
  const competingSave = localEdit?.competingSave
  const originalDeleted = !!localEdit?.originalDeleted
  const originalMissing = !!localEdit?.originalMissing

  const remote = useQuery({
    queryKey: ['bible-note', account, id],
    queryFn: ({ signal }) => withRequestTimeout(signal, 10_000, (requestSignal) => getBibleNote(id, {
      requestKey: null,
      signal: requestSignal,
    })),
    retry: false,
    enabled: !!account && canUseServer && !originalDeleted,
  })
  const downloaded = library.notes?.find((note) => note.id === id)
  const note = originalDeleted ? localEdit?.base : (canUseServer ? remote.data : undefined) ?? downloaded ?? localEdit?.base
  const otherDrafts = Object.entries(localEdit?.otherDrafts ?? {})
  const localWork = !!(localEdit?.queued || localEdit?.draft || localEdit?.competingSave || otherDrafts.length)
  const recoveredBase = localEdit?.draftBase ?? otherDrafts[0]?.[1].base ?? localEdit?.base
  if (!editing && !editorClosed && localWork && recoveredBase) setEditing(recoveredBase)
  const base = editing ?? (localWork ? recoveredBase : note)
  const isEditing = !editorClosed && (originalDeleted ? localWork : !!(editing || localWork))
  const sync = useBibleNoteEdit(base)

  const deleteMutation = useMutation({
    mutationFn: () => deleteBibleNote(id),
    onSuccess: async () => {
      await forgetDeletedBibleNote(queryClient, account, id)
      openNotePage('/bible-notes', router.push)
    },
  })

  const closeEditor = () => {
    sync.resetEditorSession()
    setEditing(undefined)
    setChosenDraft(undefined)
    setEditorClosed(true)
  }

  const leave = async () => {
    if (await draftControl.current?.flushDraft() === false) return
    openNotePage('/bible-notes', router.push)
  }

  const openDraft = async (draft: { values: BibleNoteValues; base: BibleNote }) => {
    if (await draftControl.current?.flushDraft() === false) return
    sync.resetEditorSession()
    setEditing(draft.base)
    setChosenDraft(draft.values)
    setEditorClosed(false)
    setEditorVersion((version) => version + 1)
  }

  const choose = async (kind: BibleNoteConflictChoice['kind']) => {
    const token = localEdit?.conflict?.token
    if (!token || resolving) return
    setResolving(true)
    try {
      if (await draftControl.current?.flushDraft() === false) return
      const choice = createBibleNoteConflictChoice(kind)
      const result = await sync.resolve(token, choice)
      if (result && !result.draft && !Object.keys(result.otherDrafts ?? {}).length && !result.competingSave && (kind === 'keep-server' || kind === 'keep-deletion')) closeEditor()
    } finally {
      setResolving(false)
    }
  }

  const chooseCompeting = async (kind: CompetingBibleNoteSaveChoice['kind']) => {
    const token = localEdit?.competingSave?.token
    if (!token || resolving) return
    setResolving(true)
    try {
      if (await draftControl.current?.flushDraft() === false) return
      const choice: CompetingBibleNoteSaveChoice = kind === 'keep-incoming'
        ? { kind, revision: crypto.randomUUID() }
        : { kind }
      const result = await sync.resolveCompeting(token, choice)
      // A stale tab may still show its submission instead of the surviving local draft.
      if (result) setEditorVersion((version) => version + 1)
    } finally {
      setResolving(false)
    }
  }

  if (!note) {
    if (library.loading || edits.isLoading || (canUseServer && remote.isFetching)) {
      return <p role="status">Opening Bible Note…</p>
    }
    return (
      <div className="space-y-4">
        <h2 className="text-2xl font-semibold">Note Not Found</h2>
        {canUseServer && remote.isError && (
          <Button variant="outline" onClick={() => { void remote.refetch() }}>Retry</Button>
        )}
        <Link href="/bible-notes" className="text-primary underline">Back to Notes</Link>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4">
          <Button asChild variant="ghost" size="icon">
            <Link href="/bible-notes" aria-label="Back to notes" onClick={(event) => {
              if (!isEditing || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
              event.preventDefault()
              void leave()
            }}><ArrowLeft className="h-4 w-4" /></Link>
          </Button>
          <div>
            <h2 className="text-2xl font-semibold">
              {originalDeleted ? (isEditing ? 'Local draft from a deleted note' : 'Bible Note deleted')
                : isEditing && originalMissing ? 'Local draft from an unavailable note'
                  : isEditing ? 'Edit Note' : note.title}
            </h2>
            {!isEditing && !originalDeleted && (
              <p className="text-muted-foreground text-sm">
                {format(parseISO(note.date), 'MMMM d, yyyy')} &middot; {note.verse_refs.length} verse{note.verse_refs.length !== 1 ? 's' : ''} referenced
              </p>
            )}
          </div>
        </div>
        {!isEditing && !originalDeleted && (
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => {
              setEditing(localWork ? recoveredBase : note)
              setEditorClosed(false)
            }}>
              <Pencil className="h-4 w-4 mr-2" /> Edit
            </Button>
            <Button variant="destructive" disabled={!canUseServer} onClick={() => setIsDeleteDialogOpen(true)}>
              <Trash2 className="h-4 w-4 mr-2" /> Delete
            </Button>
          </div>
        )}
      </div>
      {competingSave && (
        <CompetingBibleNoteSaves
          existingQueued={!!localEdit.queued}
          existing={(localEdit.next ?? localEdit.queued)?.values ?? localEdit.base}
          incoming={competingSave.submission.values}
          resolving={resolving}
          choose={(kind) => { void chooseCompeting(kind) }}
        />
      )}
      {!competingSave && conflict && localEdit.queued && (
        <BibleNoteConflict
          queued={(localEdit.next ?? localEdit.queued).values}
          server={conflict.server}
          missing={conflict.missing}
          resolving={resolving}
          choose={(kind) => { void choose(kind) }}
        />
      )}
      {!!otherDrafts.length && (
        <section aria-label="Drafts from other editors" className="space-y-2">
          <h3 className="font-medium">Other drafts on this device</h3>
          {otherDrafts.map(([session, draft]) => (
            <Button key={session} variant="outline" onClick={() => { void openDraft(draft) }}>
              Open draft: {draft.values.title || 'Untitled Note'}
            </Button>
          ))}
        </section>
      )}
      {(conflict || competingSave) && sync.storageError && (
        <p role="alert" className="text-sm text-destructive">
          Couldn&apos;t save your changes on this device. Try again.
        </p>
      )}
      {!isEditing && originalDeleted && localWork && (
        <Button variant="outline" onClick={() => setEditorClosed(false)}>Open local draft</Button>
      )}
      {isEditing && base && !sync.loading ? (
        <details open={!conflict && !competingSave}>
          <summary hidden={!conflict && !competingSave} className="mb-3 min-h-11 cursor-pointer rounded-md border border-border bg-card px-4 py-3 text-sm font-medium">
            Note editor
          </summary>
          <BibleNoteForm
            key={editorVersion}
            initialValues={chosenDraft ?? localEdit?.draft ?? localEdit?.next?.values ?? localEdit?.queued?.values ?? otherDrafts[0]?.[1].values ?? {
              title: base.title,
              date: toDateInputValue(base.date),
              content: base.content,
              verse_refs: base.verse_refs,
              verseInput: '',
            }}
            saveDraft={sync.saveDraft}
            submit={sync.submit}
            hasDraft={!!localEdit?.draft || !!otherDrafts.length}
            queued={!!localEdit?.queued}
            saveBlocked={!!localEdit?.queued?.attempted && !!localEdit.needsAttention && !competingSave}
            needsAttention={!!localEdit?.needsAttention}
            synced={!!localEdit?.syncedSession}
            storageError={!conflict && !competingSave && sync.storageError}
            submitLabel={originalDeleted || originalMissing ? 'Save as a new note' : 'Save Changes'}
            onClose={closeEditor}
            draftControl={draftControl}
            resolving={resolving}
            saveDraftImmediately={!!localEdit?.queued?.create}
            conflictActive={!!conflict || !!competingSave}
          />
        </details>
      ) : originalDeleted ? (
        localEdit?.replacementId && (
          <Link href={`/bible-notes/${localEdit.replacementId}`} className="text-primary underline">
            Open saved note
          </Link>
        )
      ) : !conflict && (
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
      {!isEditing && localEdit && !conflict && (
        <p role="status" className="text-sm text-muted-foreground">
          {localEdit.needsAttention ? 'Needs attention' : localEdit.queued ? 'Waiting to sync'
            : localEdit.draft ? 'Local draft' : localEdit.syncedSession || localEdit.replacementId ? 'Synced' : ''}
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
