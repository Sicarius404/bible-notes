'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { format } from 'date-fns'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { revelationSchema, sermonCaptureSchema, smallGroupNoteSchema } from '@bible-notes/shared'
import HtmlContent from '@/components/content/html-content'
import RichTextEditor from '@/components/content/rich-text-editor'
import OfflineLink from '@/components/navigation/offline-link'
import { Button } from '@/components/ui/button'
import NoteConflict from './note-conflict'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useCollectionWork } from '@/hooks/use-offline-collection'
import {
  collectionConflictToken, collectionValues, currentCollectionDraft, hasMeaningfulSermon, latestCollectionDraft, noteCollections,
  type CollectionDraftClaim, type CollectionNote, type CollectionValues, type NoteCollection,
} from '@/lib/offline-collections'
import SermonEditor, { type SermonFormData } from './sermon-editor'

const fieldLabels = {
  title: 'Title', pastor: 'Pastor', campus: 'Campus', service_type: 'Service type',
  topic: 'Topic', attendees: 'Attendees',
}

export function CollectionWorkStatus({ collection, id }: { collection: NoteCollection; id: string }) {
  const { work, resolve } = useCollectionWork(collection, id)
  const [error, setError] = useState(false)
  const queued = work?.next ?? work?.queued
  const revision = collectionConflictToken(work)
  const conflict = work?.conflict
  const otherDrafts = Object.entries(work?.drafts ?? {}).filter(([, draft]) =>
    (draft.savedAt ?? 0) < Math.max(queued?.savedAt ?? 0, work?.lastSubmittedAt ?? 0))
  const status = error || work?.rejected ? 'Needs attention'
    : queued ? collection === 'sermons' ? 'Saved on device · Waiting to sync' : 'Queued to sync'
      : latestCollectionDraft(work) ? 'Draft on device' : work?.saved ? 'Synced' : undefined
  if (!status && !conflict) return null
  return (
    <div className="space-y-3">
      {!conflict && <p className="text-sm font-medium text-muted-foreground" role="status">{status}</p>}
      {queued && latestCollectionDraft(work) && <p className="text-sm text-muted-foreground">Newer draft on this device</p>}
      {otherDrafts.length > 0 && <details className="rounded-md border px-3 py-2">
        <summary className="cursor-pointer text-sm font-medium">Earlier drafts on this device</summary>
        <div className="mt-2 grid gap-2">
          {otherDrafts.map(([session, draft]) => <Version key={session} label="Earlier draft" collection={collection} values={draft.values} />)}
        </div>
      </details>}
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
          deletedTitle={conflict.unavailable ? "Original note unavailable" : "Note deleted on another device"}
          unavailable={conflict.unavailable}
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
  onSaved?: () => void
}

function emptyValues(collection: NoteCollection): CollectionValues {
  return collectionValues(collection, {
    date: format(new Date(), 'yyyy-MM-dd'),
    content: '', title: '', pastor: '', campus: '', service_type: 'morning', topic: '', attendees: '',
  })
}

export default function CollectionEditor({ collection, id, note, close, onCreated, onSaved }: EditorProps) {
  const { work, isPending, isError, persist, clear } = useCollectionWork(collection, id)
  const [session] = useState(() => crypto.randomUUID())
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const localFirst = collection === 'sermons'
  const draftClaim = currentCollectionDraft(work, session)
  const draft = draftClaim?.draft
  const queued = work?.next ?? work?.queued
  const recovered = draft ?? queued
  const conflictOpen = !!work?.conflict
  const base = recovered ? recovered.base : note ?? null
  const sermonValues = (values: CollectionValues) => ({
    ...values,
    title: values.title === '?' ? '' : values.title,
    pastor: values.pastor === '?' ? '' : values.pastor,
    campus: values.campus === '?' ? '' : values.campus,
  })
  const stored = recovered?.values ?? (note ? collectionValues(collection, note) : emptyValues(collection))
  const values = localFirst ? sermonValues(stored) : stored
  const pending = useRef<(() => Promise<unknown>) | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastWrite = useRef<Promise<unknown>>(Promise.resolve())
  const latest = useRef<{ values: CollectionValues; base: CollectionNote | null; after?: string; claim?: CollectionDraftClaim } | null>(null)
  const discardPending = useCallback(() => {
    clearTimeout(timer.current)
    pending.current = undefined
  }, [])
  const flush = useCallback(() => {
    const write = pending.current
    discardPending()
    if (write) lastWrite.current = lastWrite.current.catch(() => {}).then(write)
    return lastWrite.current
  }, [discardPending])
  useEffect(() => {
    const flushDraft = () => { void flush() }
    window.addEventListener('offline', flushDraft)
    const hide = () => { if (document.hidden) flushDraft() }
    window.addEventListener('pagehide', flushDraft)
    window.addEventListener('online', flushDraft)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('pagehide', flushDraft)
      window.removeEventListener('offline', flushDraft)
      window.removeEventListener('online', flushDraft)
      document.removeEventListener('visibilitychange', hide)
      clearTimeout(autosaveTimer.current)
      flushDraft()
    }
  }, [flush])

  if (isPending) return <p>Loading saved work…</p>
  if (isError) return <p role="alert">Couldn’t open saved work on this device.</p>

  const commit = (next: CollectionValues, editorBase: CollectionNote | null, after?: string, claim?: CollectionDraftClaim) => {
    const normalized = localFirst ? {
      ...next, content: next.content || '<p></p>', title: next.title?.trim() || '?', pastor: next.pastor?.trim() || '?', campus: next.campus?.trim() || '?',
    } : next
    return persist(normalized, editorBase, onCreated ? 'create' : 'save', session, after, claim)
  }
  const persistDraft = (next: CollectionValues, editorBase: CollectionNote | null, after?: string, claim?: CollectionDraftClaim) => {
    discardPending()
    clearTimeout(autosaveTimer.current)
    const snapshot = { ...next }
    const revision = { values: snapshot, base: editorBase, after, claim }
    latest.current = revision
    pending.current = async () => {
      try {
        if (localFirst && !note && !queued && !work?.saved && !hasMeaningfulSermon(snapshot)) await clear(session)
        else await persist(snapshot, editorBase, 'draft', session, after, claim)
      }
      catch { setError('Couldn’t store this draft on the device.') }
    }
    if (queued && navigator.onLine && !localFirst) void flush()
    else if (!localFirst || !hasMeaningfulSermon(snapshot) || !snapshot.date) {
      timer.current = setTimeout(() => { void flush() }, localFirst ? 5000 : 350)
    }
    if (localFirst && hasMeaningfulSermon(snapshot) && snapshot.date) {
      autosaveTimer.current = setTimeout(() => {
        void (async () => {
          await lastWrite.current
          if (latest.current !== revision) return
          try {
            await commit(snapshot, editorBase, after, claim)
            if (latest.current === revision) {
              discardPending()
              latest.current = null
            }
          } catch {
            await flush()
            setError('Couldn’t save on this device. Your draft is still available if it was stored.')
          }
        })()
      }, 5000)
    }
  }
  const save = async (next: CollectionValues, editorBase: CollectionNote | null, after?: string, claim?: CollectionDraftClaim) => {
    if (localFirst && !note && !queued && !work?.saved && !hasMeaningfulSermon(next)) {
      await flush()
      close?.()
      return
    }
    clearTimeout(autosaveTimer.current)
    setSaving(true)
    setError('')
    try {
      await flush()
      const createdId = await commit(next, editorBase, after, claim)
      latest.current = null
      if (createdId) onCreated?.(createdId)
      else onSaved?.()
    } catch {
      setError('Couldn’t save on this device. Your notes are still open.')
    } finally {
      setSaving(false)
    }
  }
  const cancel = () => {
    clearTimeout(autosaveTimer.current)
    if (localFirst) {
      const snapshot = latest.current
      if (snapshot && hasMeaningfulSermon(snapshot.values) && snapshot.values.date) {
        void save(snapshot.values, snapshot.base, snapshot.after, snapshot.claim)
      } else void flush().then(close)
      return
    }
    discardPending()
    void lastWrite.current.catch(() => {}).then(() => clear(session)).then(() => close?.(),
      () => setError('Couldn’t discard this draft.'))
  }
  const formKey = localFirst ? id : work?.saved?.updated_at ?? 'initial'
  return (
    <div className="space-y-4">
      <CollectionWorkStatus collection={collection} id={id} />
      <div hidden={conflictOpen}>
        {localFirst ? (
          <OfflineSermonEditor key={formKey} initial={values as SermonFormData} base={base}
            draftClaim={draftClaim} afterRevision={draft ? draft.afterRevision : queued?.revision} existing={!!note || !!queued || (!!draft && !onCreated)}
            draft={persistDraft} save={save} cancel={cancel} saving={saving} error={error}
            status={draft && (draft.savedAt ?? 0) >= (queued?.savedAt ?? 0) ? 'Draft on device'
              : queued ? 'Saved on device · Waiting to sync' : work?.saved ? 'Synced' : undefined} />
        ) : (
          <CollectionFields key={formKey} collection={collection} initial={values} base={base}
            draftClaim={draftClaim} afterRevision={draft ? draft.afterRevision : queued?.revision}
            draft={persistDraft} save={save} cancel={cancel} saving={saving} error={error} />
        )}
      </div>
    </div>
  )
}

type FieldsProps<T extends CollectionValues> = {
  initial: T
  base: CollectionNote | null
  afterRevision?: string
  draftClaim?: CollectionDraftClaim
  draft: (values: T, base: CollectionNote | null, after?: string, claim?: CollectionDraftClaim) => void
  save: (values: T, base: CollectionNote | null, after?: string, claim?: CollectionDraftClaim) => Promise<void>
  cancel: () => void
  saving: boolean
  error: string
}

function OfflineSermonEditor({ initial, base, afterRevision, draftClaim, draft, save, cancel, saving, error, existing, status }:
  FieldsProps<SermonFormData> & { existing: boolean; status?: string }) {
  const [editorBase] = useState(base)
  const [editorRevision] = useState(afterRevision)
  const [editorClaim] = useState(draftClaim)
  const form = useForm<SermonFormData>({ resolver: zodResolver(sermonCaptureSchema), defaultValues: initial })
  useEffect(() => {
    return form.subscribe({
      formState: { values: true },
      callback: ({ values, name }) => { if (name) draft(values, editorBase, editorRevision, editorClaim) },
    })
  }, [draft, editorBase, editorClaim, editorRevision, form])
  return <SermonEditor form={form} onSave={(values) => { void save(values, editorBase, editorRevision, editorClaim) }} onCancel={cancel}
    isSaving={saving} error={error} initialView={existing ? 'notes' : 'details'} saveLabel="Save Sermon" statusLabel={status} localValues={initial} offlineDrafts />
}

function CollectionFields({ collection, initial, base, afterRevision, draftClaim, draft, save, cancel, saving, error }:
  FieldsProps<CollectionValues> & { collection: NoteCollection }) {
  const id = useId()
  const [editorBase] = useState(base)
  const [editorRevision] = useState(afterRevision)
  const [editorClaim] = useState(draftClaim)
  const [values, setValues] = useState(initial)
  const [invalid, setInvalid] = useState('')
  const update = (field: keyof CollectionValues, value: string) => {
    const next = { ...values, [field]: value }
    setValues(next)
    draft(next, editorBase, editorRevision, editorClaim)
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
      void save(values, editorBase, editorRevision, editorClaim)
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
