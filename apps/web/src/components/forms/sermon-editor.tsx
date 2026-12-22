'use client'

import { useEffect, useRef, useState } from 'react'
import type { UseFormReturn } from 'react-hook-form'
import type { z } from 'zod'
import { ArrowLeft, ArrowRight, Save, Settings2 } from 'lucide-react'
import { SERVICE_TYPES, SERVICE_TYPE_LABELS, sermonSchema } from '@bible-notes/shared'
import type { ServiceType } from '@bible-notes/shared'
import { sameCollectionValues } from '@/lib/offline-collections'
import RichTextEditor from '@/components/content/rich-text-editor'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { CampusInput } from './campus-input'
import { PastorInput } from './pastor-input'

export type SermonFormData = z.infer<typeof sermonSchema>

interface SermonEditorProps {
  form: UseFormReturn<SermonFormData>
  onSave: (data: SermonFormData) => void
  onCancel: () => void
  isSaving: boolean
  error?: string
  initialView?: 'details' | 'notes'
  saveLabel: string
  offlineDrafts?: boolean
  statusLabel?: string
  localValues?: SermonFormData
}

export default function SermonEditor({
  form,
  onSave,
  onCancel,
  isSaving,
  error,
  initialView = 'details',
  saveLabel,
  offlineDrafts = false,
  statusLabel,
  localValues,
}: SermonEditorProps) {
  const [view, setView] = useState(initialView)
  const topRef = useRef<HTMLDivElement>(null)
  const {
    register,
    watch,
    setValue,
    trigger,
    handleSubmit,
    formState: { errors, isDirty },
  } = form
  const values = watch()

  // Protect notes if the browser tab is accidentally closed before saving.
  useEffect(() => {
    if (!isDirty || offlineDrafts) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [isDirty, offlineDrafts])

  function changeView(next: 'details' | 'notes') {
    setView(next)
    topRef.current?.scrollIntoView({ block: 'start' })
  }

  async function startWriting() {
    const valid = await trigger(['date', 'title', 'pastor', 'campus', 'service_type'], {
      shouldFocus: true,
    })
    if (valid) changeView('notes')
  }

  function cancel() {
    if (offlineDrafts || !isDirty || window.confirm('Discard your unsaved sermon changes?')) onCancel()
  }

  return (
    <div ref={topRef} className="min-w-0 scroll-mt-[calc(env(safe-area-inset-top)+5rem)]">
      <form
        onSubmit={(event) => {
          void handleSubmit(onSave, (invalid) => {
            if (Object.keys(invalid).some((field) => field !== 'content')) changeView('details')
            else changeView('notes')
          })(event)
        }}
        className="space-y-4"
      >
        <div className="sticky top-[calc(env(safe-area-inset-top)+4.5rem)] z-20 flex min-w-0 items-center gap-2 border-b bg-background/95 py-3 backdrop-blur md:top-0">
          {view === 'notes' ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11 shrink-0"
                onClick={() => changeView('details')}
                disabled={isSaving}
              >
                <Settings2 className="mr-1 h-4 w-4" /> Details
              </Button>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{values.title || 'Sermon notes'}</p>
                <p className="text-xs text-muted-foreground">
                  {isSaving ? 'Saving…' : offlineDrafts && isDirty && localValues && !sameCollectionValues(values, localValues)
                    ? 'Saving a local draft…' : statusLabel || (isDirty ? (offlineDrafts ? 'Saving a local draft…' : 'Unsaved changes') : 'Ready to take notes')}
                </p>
              </div>
              <Button type="submit" disabled={isSaving} className="min-h-11 shrink-0">
                <Save className="mr-1 h-4 w-4" />
                {isSaving ? 'Saving…' : 'Save'}
              </Button>
            </>
          ) : (
            <>
              <div className="min-w-0 flex-1">
                <h3 className="font-semibold">Sermon details</h3>
                <p className="text-xs text-muted-foreground">
                  Set up once, then focus on your notes.
                </p>
              </div>
              <Button type="button" variant="ghost" onClick={cancel} disabled={isSaving}>
                {offlineDrafts ? 'Back' : 'Cancel'}
              </Button>
            </>
          )}
        </div>

        <div
          hidden={view !== 'details'}
          className="space-y-5 rounded-xl border bg-card p-4 sm:p-6 [&_input]:min-h-11 [&_input]:text-base"
        >
          <div className="space-y-2">
            <Label htmlFor="sermon-title">Title{offlineDrafts ? ' (optional)' : ''}</Label>
            <Input
              id="sermon-title"
              placeholder="What is today's sermon about?"
              {...register('title')}
              aria-invalid={!!errors.title}
            />
            {errors.title && (
              <p role="alert" className="text-sm text-destructive">
                {errors.title.message}
              </p>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="sermon-pastor">Pastor</Label>
              <PastorInput
                id="sermon-pastor"
                value={values.pastor}
                onChange={(value) =>
                  setValue('pastor', value, { shouldValidate: true, shouldDirty: true })
                }
                placeholder="Pastor name"
              />
              {errors.pastor && (
                <p role="alert" className="text-sm text-destructive">
                  {errors.pastor.message}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="sermon-campus">Campus</Label>
              <CampusInput
                id="sermon-campus"
                value={values.campus}
                onChange={(value) =>
                  setValue('campus', value, { shouldValidate: true, shouldDirty: true })
                }
                placeholder="Campus name"
              />
              {errors.campus && (
                <p role="alert" className="text-sm text-destructive">
                  {errors.campus.message}
                </p>
              )}
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="sermon-date">Date</Label>
            <Input
              id="sermon-date"
              type="date"
              className="min-w-0 max-w-full"
              {...register('date')}
              aria-invalid={!!errors.date}
            />
            {errors.date && (
              <p role="alert" className="text-sm text-destructive">
                {errors.date.message}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label id="sermon-service-label">Service type</Label>
            <ToggleGroup
              type="single"
              aria-labelledby="sermon-service-label"
              value={values.service_type}
              onValueChange={(value) => {
                if (value)
                  setValue('service_type', value as ServiceType, {
                    shouldValidate: true,
                    shouldDirty: true,
                  })
              }}
              className="grid w-full grid-cols-3 gap-1 rounded-xl border bg-muted/30 p-1"
            >
              {SERVICE_TYPES.map((type) => (
                <ToggleGroupItem
                  key={type}
                  value={type}
                  className="min-h-11 w-full min-w-0 rounded-lg px-1"
                >
                  {SERVICE_TYPE_LABELS[type]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {errors.service_type && (
              <p role="alert" className="text-sm text-destructive">
                {errors.service_type.message}
              </p>
            )}
          </div>
          <Button
            type="button"
            onClick={startWriting}
            className="min-h-12 w-full"
            disabled={isSaving}
          >
            {initialView === 'notes' ? 'Back to notes' : 'Start taking notes'}{' '}
            <ArrowRight className="ml-2 h-4 w-4" />
          </Button>
          <p className="text-center text-xs text-muted-foreground">
            You can change these details while writing.
          </p>
        </div>

        {/* Keep the editor mounted when switching views so selection and undo history survive. */}
        <div hidden={view !== 'notes'} className="space-y-3">
          <RichTextEditor
            disabled={isSaving}
            focused
            value={values.content || ''}
            onChange={(html) =>
              setValue('content', html, { shouldValidate: true, shouldDirty: true })
            }
            placeholder="Sermon notes — capture a thought, verse, or takeaway…"
          />
          {errors.content && (
            <p role="alert" className="text-sm text-destructive">
              {errors.content.message}
            </p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-[env(safe-area-inset-bottom)]">
            <Button type="button" variant="ghost" onClick={cancel} disabled={isSaving}>
              <ArrowLeft className="mr-1 h-4 w-4" /> {offlineDrafts ? 'Back' : 'Cancel'}
            </Button>
            <Button type="submit" disabled={isSaving} className="min-h-11">
              <Save className="mr-2 h-4 w-4" />
              {isSaving ? 'Saving…' : saveLabel}
            </Button>
          </div>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </form>
    </div>
  )
}
