'use client'

import { useEffect, useRef } from 'react'
import { format } from 'date-fns'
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
import { useBibleNoteSync } from '@/components/providers/bible-note-sync-provider'
import { X, Plus, ArrowLeft } from 'lucide-react'
import Link from 'next/link'

const formSchema = bibleNoteSchema.extend({
  title: bibleNoteSchema.shape.title.max(255, 'Title must be 255 characters or fewer'),
  verse_refs: z.array(z.string()).min(1, 'Add a verse reference'),
  verseInput: z.string(),
})

type FormData = z.infer<typeof formSchema>
type Sync = NonNullable<ReturnType<typeof useBibleNoteSync>>

export default function NewBibleNotePage() {
  const sync = useBibleNoteSync()
  if (!sync) return <Link href="/login?redirect=/bible-notes/new">Sign in to write a Bible Note</Link>
  if (!sync.creation) {
    return sync.storageError
      ? <p role="alert">Couldn&apos;t open local note storage. Reload the page to try again.</p>
      : <p role="status">Opening note editor…</p>
  }

  return <BibleNoteForm {...sync} creation={sync.creation} />
}

function BibleNoteForm({ creation, storageError, saveDraft, submit }: Sync & { creation: NonNullable<Sync['creation']> }) {
  const autosave = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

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
    defaultValues: creation.draft ?? creation.queued?.values ?? {
      title: '',
      date: format(new Date(), 'yyyy-MM-dd'),
      content: '',
      verse_refs: [],
      verseInput: '',
    },
  })

  const [content, verseRefs, verseInput] = useWatch({
    control,
    name: ['content', 'verse_refs', 'verseInput'],
  })
  const detectedVerses = extractVerseRefs(content).filter((ref) => !verseRefs.includes(ref))

  useEffect(() => {
    const unsubscribe = subscribe({
      formState: { values: true },
      callback: ({ values, name }) => {
        if (!name) return
        clearTimeout(autosave.current)
        autosave.current = setTimeout(() => { void saveDraft(values) }, 350)
      },
    })
    return () => {
      unsubscribe()
      clearTimeout(autosave.current)
    }
  }, [saveDraft, subscribe])

  const onSubmit = async (data: FormData) => {
    clearTimeout(autosave.current)
    await submit(data)
    reset(data, { keepValues: true })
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

  const hasDraft = !!creation.draft || isDirty
  const unchangedSubmission = !!(creation.queued || creation.syncedId) &&
    !hasDraft && !creation.needsAttention && !storageError
  const status = isSubmitting ? 'Saving on this device…'
    : creation.needsAttention ? 'Needs attention'
    : creation.queued ? 'Waiting to sync'
    : creation.syncedId ? 'Synced'
    : creation.draft ? 'Local draft'
    : ''

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Link href="/bible-notes">
          <Button variant="ghost" size="icon">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div>
          <h2 className="text-2xl font-semibold">New Bible Note</h2>
          <p className="text-muted-foreground">Record your Bible study insights</p>
        </div>
      </div>

      <form method="post" onSubmit={(event) => { void handleSubmit(onSubmit)(event) }} className="space-y-6">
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
        <div className="flex items-center justify-end gap-3">
          <Link href="/bible-notes">
            <Button type="button" variant="outline" className="hover:scale-[1.02] active:scale-95 transition-all duration-200">
              Cancel
            </Button>
          </Link>
          <Button
            type="submit"
            className="hover:scale-[1.02] active:scale-95 transition-all duration-200 shadow-md shadow-primary/20"
            disabled={isSubmitting || creation.queued?.attempted || unchangedSubmission}
          >
            {creation.syncedId ? 'Save as New Note' : 'Save Note'}
          </Button>
        </div>

        <p role="status" className="text-sm text-muted-foreground">{status}</p>
        {(creation.queued || creation.syncedId) && creation.draft && (
          <p className="text-sm text-muted-foreground">Local draft</p>
        )}
        {creation.syncedId && (
          <Link href={`/bible-notes/${creation.syncedId}`} className="text-sm text-primary underline">View saved note</Link>
        )}
        {creation.needsAttention && (
          <p className="text-sm text-destructive">PocketBase couldn&apos;t confirm this version. Your note is still on this device.</p>
        )}
        {storageError && (
          <p role="alert" className="text-sm text-destructive">Couldn&apos;t save this note on your device. Try saving again.</p>
        )}
      </form>
    </div>
  )
}
