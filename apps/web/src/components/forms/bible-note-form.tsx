'use client'

import { useCallback, useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { extractVerseRefs, bibleNoteSchema } from '@bible-notes/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import RichTextEditor from '@/components/content/rich-text-editor'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { sameBibleNoteValues } from '@/lib/bible-note-conflict'
import type { BibleNoteValues } from '@/lib/offline-bible-note-sync'
import { X, Plus } from 'lucide-react'
import Link from 'next/link'

const formSchema = bibleNoteSchema.extend({
  title: bibleNoteSchema.shape.title.max(255, 'Title must be 255 characters or fewer'),
  verse_refs: z.array(z.string()).min(1, 'Add a verse reference'),
  verseInput: z.string(),
})

type FormData = z.infer<typeof formSchema>

export type BibleNoteDraftControl = { flushDraft: () => Promise<boolean> }

type BibleNoteFormProps = {
  initialValues: BibleNoteValues
  saveDraft: (values: BibleNoteValues, baseline?: BibleNoteValues) => Promise<void | boolean>
  submit: (values: BibleNoteValues, baseline?: BibleNoteValues) => Promise<void | boolean>
  hasDraft: boolean
  queued: boolean
  saveBlocked: boolean
  synced: boolean
  needsAttention: boolean
  storageError: boolean
  submitLabel: string
  onClose?: () => void
  savedHref?: string
  navigate?: (path: string) => void | Promise<void>
  draftControl?: Ref<BibleNoteDraftControl>
  resolving?: boolean
  saveDraftImmediately?: boolean
  conflictActive?: boolean
}

export default function BibleNoteForm({
  initialValues, saveDraft, submit, hasDraft, queued, saveBlocked, synced,
  needsAttention, storageError, submitLabel, onClose, savedHref, draftControl, resolving, saveDraftImmediately,
  conflictActive, navigate,
}: BibleNoteFormProps) {
  const originalValues = useRef(initialValues)
  const autosave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastSubmitted = useRef<BibleNoteValues | undefined>(undefined)
  const pendingDraft = useRef<BibleNoteValues | undefined>(undefined)
  const writingDraft = useRef<Promise<void | boolean> | undefined>(undefined)
  const lastDraftFlush = useRef<(() => Promise<boolean>) | undefined>(undefined)

  const {
    register,
    handleSubmit,
    control,
    setValue,
    reset,
    subscribe,
    formState: { errors, isDirty, isSubmitting },
  } = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: initialValues,
  })

  const [content, verseRefs, verseInput] = useWatch({
    control,
    name: ['content', 'verse_refs', 'verseInput'],
  })
  const detectedVerses = extractVerseRefs(content).filter((ref) => !verseRefs.includes(ref))

  const flushDraft = useCallback(async () => {
    clearTimeout(autosave.current)
    const values = pendingDraft.current
    if (!values) return (await writingDraft.current?.catch(() => false)) !== false

    pendingDraft.current = undefined
    if (lastSubmitted.current && sameBibleNoteValues(lastSubmitted.current, values)) {
      return (await writingDraft.current?.catch(() => false)) !== false
    }
    const baseline = originalValues.current
    const write = Promise.resolve(writingDraft.current).catch(() => false).then(() => saveDraft(values, baseline))
    writingDraft.current = write
    const saved = (await write.catch(() => false)) !== false
    if (!saved && writingDraft.current === write && !pendingDraft.current) pendingDraft.current = values
    return saved
  }, [saveDraft])

  useImperativeHandle(draftControl, () => ({ flushDraft }), [flushDraft])

  useEffect(() => {
    // A create can turn into a sync conflict during the debounce window.
    // Restart the pending write with the editor that now owns the draft.
    if (pendingDraft.current) autosave.current = setTimeout(() => { void flushDraft() }, 350)
    const unsubscribe = subscribe({
      formState: { values: true },
      callback: ({ values, name }) => {
        if (!name) return
        if (lastSubmitted.current && sameBibleNoteValues(lastSubmitted.current, values) && !pendingDraft.current) return
        clearTimeout(autosave.current)
        pendingDraft.current = values
        // A replacement may finish and close this editor at any time.
        if (saveDraftImmediately) void flushDraft()
        else autosave.current = setTimeout(() => { void flushDraft() }, 350)
      },
    })
    return () => {
      unsubscribe()
      clearTimeout(autosave.current)
    }
  }, [flushDraft, saveDraftImmediately, subscribe])

  useEffect(() => { lastDraftFlush.current = flushDraft }, [flushDraft])
  useEffect(() => {
    const save = () => { void lastDraftFlush.current?.() }
    const onVisibility = () => { if (document.visibilityState === 'hidden') save() }
    window.addEventListener('pagehide', save)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', save)
      document.removeEventListener('visibilitychange', onVisibility)
      save()
    }
  }, [])

  const onSubmit = async (data: FormData) => {
    clearTimeout(autosave.current)
    const submittedDraft = pendingDraft.current
    lastSubmitted.current = data
    pendingDraft.current = undefined
    const previous = writingDraft.current
    // Serialize submission against both older writes and any same-tick
    // draft notification that arrives while the save awaits IndexedDB.
    const submitted = Promise.resolve(previous).catch(() => false)
      .then(() => submit(data, originalValues.current)).catch(() => false)
    writingDraft.current = submitted
    if ((await submitted) !== false) {
      if (!pendingDraft.current && writingDraft.current === submitted) reset(data, { keepValues: true })
    } else {
      lastSubmitted.current = undefined
      if (!pendingDraft.current) {
        pendingDraft.current = submittedDraft ?? data
        void flushDraft()
      }
    }
  }

  const close = async () => {
    if (await flushDraft()) onClose?.()
  }

  const follow = (event: React.MouseEvent<HTMLAnchorElement>, path: string) => {
    if (!navigate || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    void navigate(path)
  }

  const handleAddVerse = () => {
    const trimmed = verseInput.trim()
    if (!trimmed) return
    if (!verseRefs.includes(trimmed)) {
      setValue('verse_refs', [...verseRefs, trimmed], { shouldDirty: true, shouldValidate: true })
    }
    setValue('verseInput', '', { shouldDirty: true })
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      handleAddVerse()
    }
  }

  const unchangedSubmission = (queued || synced) && !hasDraft && !isDirty && !needsAttention && !storageError
  const status = isSubmitting ? 'Saving on this device…'
    : needsAttention ? 'Needs attention'
    : queued ? 'Waiting to sync'
    : synced ? 'Synced'
    : hasDraft ? 'Local draft'
    : ''

  return (
    <form
      method="post"
      onSubmit={(event) => { void handleSubmit(onSubmit)(event) }}
      inert={resolving}
      aria-busy={resolving}
      className="space-y-6"
    >
      <Card className="border-primary/20 shadow-md bg-card/60 backdrop-blur-sm">
        <CardHeader>
          <CardTitle>Note Details</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Title */}
          <div className="space-y-2">
            <Label htmlFor="title">Title</Label>
            <Input
              id="title"
              maxLength={255}
              placeholder="Enter a title for your note..."
              {...register('title')}
            />
            {errors.title && (
              <p className="text-sm text-destructive">{errors.title.message}</p>
            )}
          </div>

          {/* Date */}
          <div className="space-y-2">
            <Label htmlFor="date">Date</Label>
            <Input
              id="date"
              type="date"
              {...register('date')}
            />
            {errors.date && (
              <p className="text-sm text-destructive">{errors.date.message}</p>
            )}
          </div>

          {/* Verse References */}
          <div className="space-y-2">
            <Label htmlFor="verse_refs">Verse References</Label>
            <div className="flex flex-wrap gap-2 mb-2">
              {verseRefs.map((ref) => (
                <Badge key={ref} variant="secondary" className="flex items-center gap-1">
                  {ref}
                  <button
                    type="button"
                    aria-label={`Remove ${ref}`}
                    onClick={() => setValue('verse_refs', verseRefs.filter((value) => value !== ref), { shouldDirty: true })}
                    className="ml-1 rounded-full hover:bg-primary/20 p-0.5"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              ))}
            </div>
            <div className="flex gap-2">
              <Input
                id="verse_refs"
                placeholder="e.g. John 3:16"
                aria-invalid={!!errors.verse_refs}
                aria-describedby={errors.verse_refs ? 'verse-refs-error' : 'verse-refs-help'}
                {...register('verseInput')}
                onKeyDown={handleKeyDown}
              />
              <Button type="button" variant="outline" aria-label="Add verse reference" onClick={handleAddVerse}>
                <Plus className="h-4 w-4" />
              </Button>
            </div>
            <p id="verse-refs-help" className="text-xs text-muted-foreground">Press Enter to add a verse reference</p>
            {errors.verse_refs && (
              <p id="verse-refs-error" role="alert" className="text-sm text-destructive">{errors.verse_refs.message}</p>
            )}
          </div>

          {/* Content */}
          <div className="space-y-2">
            <Label htmlFor="content">Content</Label>
            <RichTextEditor
              value={content || ''}
              onChange={(html) => setValue('content', html, { shouldValidate: true, shouldDirty: true })}
              placeholder="Write your notes here..."
            />
            {errors.content && (
              <p className="text-sm text-destructive">{errors.content.message}</p>
            )}

            {/* Detected verses */}
            {detectedVerses.length > 0 && (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <span>Detected verses:</span>
                {detectedVerses.map((ref) => (
                  <button
                    key={ref}
                    type="button"
                    onClick={() => setValue('verse_refs', [...verseRefs, ref], { shouldDirty: true, shouldValidate: true })}
                    className="text-primary hover:underline cursor-pointer"
                  >
                    {ref}
                  </button>
                ))}
                <span className="text-xs">(click to add)</span>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Actions */}
      <div className="sticky bottom-0 z-20 flex flex-wrap items-center justify-between gap-2 border-t border-border bg-background pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:static">
        <div className="min-w-0 space-y-1 text-sm text-muted-foreground">
          <p role="status">{conflictActive ? '' : status}</p>
          {(queued || synced) && hasDraft && <p>Local draft</p>}
          {savedHref && <Link href={savedHref} onClick={(event) => follow(event, savedHref)} className="text-primary underline">View saved note</Link>}
        </div>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {onClose ? (
            <Button type="button" variant="outline" onClick={() => { void close() }}>Close editor</Button>
          ) : (
            <Button asChild variant="outline"><Link href="/bible-notes" onClick={(event) => follow(event, '/bible-notes')}>Cancel</Link></Button>
          )}
          <Button type="submit" disabled={isSubmitting || saveBlocked || unchangedSubmission}>
            {submitLabel}
          </Button>
        </div>
      </div>

      {needsAttention && !conflictActive && (
        <p className="text-sm text-destructive">This save couldn&apos;t be confirmed. Your note is still on this device.</p>
      )}
      {storageError && (
        <p role="alert" className="text-sm text-destructive">Couldn&apos;t save this note on your device. Try saving again.</p>
      )}
    </form>
  )
}
