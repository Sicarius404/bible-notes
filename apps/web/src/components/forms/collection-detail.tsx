'use client'

import { useState, useSyncExternalStore } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { getPocketBase } from '@bible-notes/pocketbase-client'
import HtmlContent from '@/components/content/html-content'
import CollectionEditor, { CollectionWorkStatus } from './collection-editor'
import OfflineLink from '@/components/navigation/offline-link'
import DeleteDialog from '@/components/delete-dialog'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { useCollectionRecord, useOfflineCollection } from '@/hooks/use-offline-collection'
import { collectionValues, latestCollectionDraft, noteCollections, removeCollectionRecord, type NoteCollection } from '@/lib/offline-collections'

function subscribeToDocumentPath() {
  return () => {}
}

export default function CollectionDetail({ collection, id, label }: { collection: NoteCollection; id: string; label: string }) {
  const path = noteCollections[collection].path
  const documentId = useSyncExternalStore(
    subscribeToDocumentPath,
    () => window.location.pathname.startsWith(path + '/') ? window.location.pathname.slice(path.length + 1) : '',
    () => '',
  )
  const noteId = id === 'offline' ? documentId : id
  return noteId && noteId !== 'offline' && <NoteDetail key={noteId} collection={collection} id={noteId} label={label} />
}

function NoteDetail({ collection, id, label }: { collection: NoteCollection; id: string; label: string }) {
  const [editing, setEditing] = useState<boolean>()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const { note, work, workKey, loading, canUseServer, retry } = useCollectionRecord(collection, id)
  const { change } = useOfflineCollection(collection)
  const client = useQueryClient()
  const { path, label: library } = noteCollections[collection]
  const remove = useMutation({
    mutationFn: () => getPocketBase().collection(collection).delete(id),
    onSuccess: async () => {
      await change((state) => removeCollectionRecord(state, id))
      void client.invalidateQueries()
      window.location.assign(path)
    },
  })
  if (loading) return <p>Loading {label.toLowerCase()}…</p>
  const isEditing = editing ?? !!(latestCollectionDraft(work) || work?.queued)
  const values = collection === 'sermons' && !work?.conflict && (work?.next ?? work?.queued)?.values ||
    (note && collectionValues(collection, note))
  return <div className="min-w-0 space-y-5 [overflow-wrap:anywhere]">
    {!(isEditing && collection === 'sermons') && <OfflineLink className="inline-flex min-h-11 items-center gap-2 text-sm text-primary" href={path}>← {library}</OfflineLink>}
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-2xl font-semibold">{values?.title || values?.topic || (collection === 'sermons' ? '?' : label)}</h2>
        {values && <p className="text-sm text-muted-foreground">
          {[values.date, values.pastor, values.campus, values.service_type, values.attendees].filter(Boolean).join(' · ')}
        </p>}
      </div>
      {!isEditing && note && !work?.deleted && <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setEditing(true)}>{collection === 'sermons' ? 'Edit Notes' : 'Edit'}</Button>
        <Button variant="destructive" disabled={!canUseServer || !!work?.queued}
          onClick={() => setConfirmDelete(true)}>Delete</Button>
      </div>}
    </header>
    {isEditing ? <CollectionEditor collection={collection} id={workKey} note={note}
      close={() => collection === 'sermons' ? window.location.assign(path) : setEditing(false)}
      onSaved={collection === 'sermons' ? () => window.location.assign(path) : undefined} /> : <>
      <CollectionWorkStatus collection={collection} id={workKey} />
      {note && !work?.deleted ? <Card><CardContent className="p-4 sm:p-6"><HtmlContent html={note.content} linkifyVerses /></CardContent></Card>
        : <div className="space-y-2">
          <p className="text-sm text-muted-foreground">This note is unavailable.</p>
          {canUseServer && !work?.deleted && <Button variant="outline" onClick={() => void retry()}>Retry</Button>}
        </div>}
    </>}
    <DeleteDialog isOpen={confirmDelete} title={`Delete ${label}`} description="This action cannot be undone."
      onConfirm={() => remove.mutate()} onCancel={() => setConfirmDelete(false)} isLoading={remove.isPending}
      error={remove.isError ? 'Couldn’t delete this note.' : null} />
  </div>
}
