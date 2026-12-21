'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { format } from 'date-fns'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { revelationSchema, sermonSchema, smallGroupNoteSchema } from '@bible-notes/shared'
import HtmlContent from '@/components/content/html-content'
import RichTextEditor from '@/components/content/rich-text-editor'
import OfflineLink from '@/components/navigation/offline-link'
import { Button } from '@/components/ui/button'
import NoteConflict from './note-conflict'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useCollectionWork } from '@/hooks/use-offline-collection'
import { collectionValues, noteCollections, type CollectionNote, type CollectionValues, type NoteCollection } from '@/lib/offline-collections'
import SermonEditor, { type SermonFormData } from './sermon-editor'

const fieldLabels = {
  title: 'Title', pastor: 'Pastor', campus: 'Campus', service_type: 'Service type',
  topic: 'Topic', attendees: 'Attendees',
}

export function CollectionWorkStatus({ collection, id }: { collection: NoteCollection; id: string }) {
  const { work, resolve } = useCollectionWork(collection, id)
  const [error, setError] = useState(false)
  const queued = work?.next ?? work?.queued
  const revision = work?.queued?.revision
  const conflict = work?.conflict
  const status = error || work?.rejected ? 'Needs attention'
    : queued ? 'Queued to sync' : work?.draft ? 'Draft on device' : work?.saved ? 'Synced' : undefined
  if (!status && !conflict) return null
  return (
    <div className="space-y-3">
      {!conflict && <p className="text-sm font-medium text-muted-foreground" role="status">{status}</p>}
      {queued && work?.draft && <p className="text-sm text-muted-foreground">Newer draft on this device</p>}
      {error && <p role="alert" className="text-sm text-destructive">Couldn’t apply the conflict choice.</p>}
      {work?.rejected && <p className="text-sm">The server couldn’t save this version. Edit your note and try again.</p>}
      {work?.saved && work.saved.id !== id && (
        <OfflineLink className="text-sm text-primary underline" href={`${noteCollections[collection].path}/${work.saved.id}`}>
          Open synced note
        </OfflineLink>
      )}
      {conflict && queued && revision && (
        <NoteConflict
          local={<Version label="Queued save" collection={collection} values={queued.values} />}
          server={conflict.server && <Version label="Server version" collection={collection} values={conflict.server} />}
          deletedTitle="Note deleted on another device"
          choose={(choice) => { void resolve(revision, choice).then(() => setError(false), () => setError(true)) }}
        />
      )}
    </div>
  )
}

function Version({ label, collection, values }: { label: string; collection: NoteCollection; values: CollectionValues }) {
  return <article className="min-w-0 space-y-2 rounded-md border p-3">
    <h4 className="font-semibold">{label}</h4>
    <time dateTime={values.date.slice(0, 10)} className="text-sm">{values.date.slice(0, 10)}</time>
    <dl className="grid gap-1 text-sm">
      {noteCollections[collection].fields.map((field) => <div className="break-words" key={field}>
        <dt className="inline font-medium">{fieldLabels[field]} </dt><dd className="inline">{values[field]}</dd>
      </div>)}
    </dl>
    <HtmlContent html={values.content} />
  </article>
}

type EditorProps = {
  collection: NoteCollection
  id: string
  note?: CollectionNote
  close?: () => void
  onCreated?: (id: string) => void
}

function emptyValues(collection: NoteCollection): CollectionValues {
  return collectionValues(collection, {
    date: format(new Date(), 'yyyy-MM-dd'),
    content: '', title: '', pastor: '', campus: '', service_type: 'morning', topic: '', attendees: '',
  })
}

export default function CollectionEditor({ collection, id, note, close, onCreated }: EditorProps) {
  const { work, isPending, isError, persist, clear } = useCollectionWork(collection, id)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const draft = work?.draft
  const queued = work?.next ?? work?.queued
  const recovered = draft ?? queued
  const conflictOpen = !!work?.conflict
  const base = recovered ? recovered.base : note ?? null
  const values = recovered?.values ?? (note ? collectionValues(collection, note) : emptyValues(collection))
  const pending = useRef<(() => void) | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const discardPending = useCallback(() => {
    clearTimeout(timer.current)
    pending.current = undefined
  }, [])
  const flush = useCallback(() => {
    const write = pending.current
    discardPending()
    write?.()
  }, [discardPending])
  useEffect(() => {
    const hide = () => { if (document.hidden) flush() }
    window.addEventListener('pagehide', flush)
    window.addEventListener('online', flush)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('online', flush)
      document.removeEventListener('visibilitychange', hide)
      flush()
    }
  }, [flush])
  if (isPending) return <p>Loading saved work…</p>
  if (isError) return <p role="alert">Couldn’t open saved work on this device.</p>

  const persistDraft = (next: CollectionValues, editorBase: CollectionNote | null) => {
    discardPending()
    const snapshot = { ...next }
    pending.current = () => {
      void persist(snapshot, editorBase, 'draft').catch(() => setError('Couldn’t store this draft on the device.'))
    }
    // An acknowledgement can remount the editor with a new base at any time.
    if (queued && navigator.onLine) flush()
    else timer.current = setTimeout(flush, 350)
  }
  const save = async (next: CollectionValues, editorBase: CollectionNote | null) => {
    discardPending()
    setSaving(true)
    setError('')
    try {
      const createdId = await persist(next, editorBase, onCreated ? 'create' : 'save')
      if (createdId) onCreated?.(createdId)
    } catch {
      setError('Couldn’t queue this save on the device.')
    } finally {
      setSaving(false)
    }
  }
  const cancel = () => {
    discardPending()
    void clear().then(() => close?.(), () => setError('Couldn’t discard this draft.'))
  }
  const formKey = work?.saved?.updated_at ?? 'initial'
  return (
    <div className="space-y-4">
      <CollectionWorkStatus collection={collection} id={id} />
      <div hidden={conflictOpen}>
        {collection === 'sermons' ? (
          <OfflineSermonEditor key={formKey} initial={values as SermonFormData} base={base} existing={!!note}
            draft={persistDraft} save={save} cancel={cancel} saving={saving} error={error} />
        ) : (
          <CollectionFields key={formKey} collection={collection} initial={values} base={base}
            draft={persistDraft} save={save} cancel={cancel} saving={saving} error={error} />
        )}
      </div>
    </div>
  )
}

type FieldsProps<T extends CollectionValues> = {
  initial: T
  base: CollectionNote | null
  draft: (values: T, base: CollectionNote | null) => void
  save: (values: T, base: CollectionNote | null) => Promise<void>
  cancel: () => void
  saving: boolean
  error: string
}

function OfflineSermonEditor({ initial, base, draft, save, cancel, saving, error, existing }:
  FieldsProps<SermonFormData> & { existing: boolean }) {
  const [editorBase] = useState(base)
  const form = useForm<SermonFormData>({ resolver: zodResolver(sermonSchema), defaultValues: initial })
  useEffect(() => {
    return form.subscribe({
      formState: { values: true },
      callback: ({ values, name }) => { if (name) draft(values, editorBase) },
    })
  }, [draft, editorBase, form])
  return <SermonEditor form={form} onSave={(values) => { void save(values, editorBase) }} onCancel={cancel}
    isSaving={saving} error={error} initialView={existing ? 'notes' : 'details'} saveLabel="Save Sermon" offlineDrafts />
}

function CollectionFields({ collection, initial, base, draft, save, cancel, saving, error }:
  FieldsProps<CollectionValues> & { collection: NoteCollection }) {
  const id = useId()
  const [editorBase] = useState(base)
  const [values, setValues] = useState(initial)
  const [invalid, setInvalid] = useState('')
  const update = (field: keyof CollectionValues, value: string) => {
    const next = { ...values, [field]: value }
    setValues(next)
    draft(next, editorBase)
  }
  return (
    <form className="space-y-4 rounded-xl border bg-card p-4 sm:p-6" onSubmit={(event) => {
      event.preventDefault()
      const schema = collection === 'small_group_notes' ? smallGroupNoteSchema : revelationSchema
      const validation = schema.safeParse(values)
      if (!validation.success) {
        setInvalid(validation.error.issues[0].message)
        return
      }
      setInvalid('')
      void save(values, editorBase)
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor={`${id}-date`}>Date</Label>
          <Input id={`${id}-date`} type="date" required value={values.date} onChange={(e) => update('date', e.target.value)} />
        </div>
        {noteCollections[collection].fields.map((field) => <div key={field} className="space-y-2">
          <Label htmlFor={`${id}-${field}`}>{fieldLabels[field]}</Label>
          {field === 'service_type' ? (
            <select id={`${id}-${field}`} className="min-h-10 w-full rounded-md border bg-background px-3"
              value={values.service_type} onChange={(e) => update(field, e.target.value)}>
              <option value="unknown">Unknown</option>
              <option value="morning">Morning</option>
              <option value="evening">Evening</option>
              <option value="special">Special</option>
            </select>
          ) : <Input id={`${id}-${field}`} required value={values[field] ?? ''} onChange={(e) => update(field, e.target.value)} />}
        </div>)}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">Notes</p>
        <RichTextEditor value={values.content} onChange={(value) => update('content', value)} />
      </div>
      {(invalid || error) && <p className="text-sm text-destructive" role="alert">{error || invalid}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button>
        <Button type="button" variant="outline" onClick={cancel}>Cancel</Button>
      </div>
    </form>
  )
}
