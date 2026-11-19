'use client'

import { useState, useCallback } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { format, parseISO } from 'date-fns'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { getSermon, updateSermon, deleteSermon } from '@bible-notes/pocketbase-client'
import { SERVICE_TYPE_LABELS, sermonSchema, toDateInputValue } from '@bible-notes/shared'
import SermonEditor, { type SermonFormData } from '@/components/forms/sermon-editor'
import DeleteDialog from '@/components/delete-dialog'
import HtmlContent from '@/components/content/html-content'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { ArrowLeft, Pencil, Trash2, Church } from 'lucide-react'

export default function SermonDetailPage() {
  const params = useParams()
  const router = useRouter()
  const queryClient = useQueryClient()
  const id = params.id as string
  const [isEditing, setIsEditing] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const { data: sermon, isLoading } = useQuery({
    queryKey: ['sermon', id],
    queryFn: () => getSermon(id),
  })
  const form = useForm<SermonFormData>({
    resolver: zodResolver(sermonSchema),
    defaultValues: {
      date: '',
      title: '',
      pastor: '',
      campus: '',
      service_type: 'morning',
      content: '',
    },
  })
  const { reset } = form
  const updateMutation = useMutation({
    mutationFn: (data: SermonFormData) => updateSermon(id, data),
    onSuccess: (updated) => {
      queryClient.setQueryData(['sermon', id], updated)
      queryClient.invalidateQueries({ queryKey: ['sermons'] })
      reset({ ...updated, date: toDateInputValue(updated.date) })
      setIsEditing(false)
    },
  })
  const deleteMutation = useMutation({
    mutationFn: () => deleteSermon(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['sermons'] })
      router.push('/sermons')
    },
  })
  const handleEdit = useCallback(() => {
    if (sermon) {
      reset({
        date: toDateInputValue(sermon.date),
        title: sermon.title,
        pastor: sermon.pastor,
        campus: sermon.campus,
        service_type: sermon.service_type,
        content: sermon.content,
      })
      updateMutation.reset()
      setIsEditing(true)
    }
  }, [sermon, reset, updateMutation])

  if (isLoading || !sermon) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-4">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Back to sermons"
            onClick={() => router.push('/sermons')}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <h2 className="text-2xl font-semibold">
            {isLoading ? 'Loading...' : 'Sermon not found'}
          </h2>
        </div>
        {!isLoading && (
          <p className="text-muted-foreground">
            The sermon you are looking for does not exist or has been deleted.
          </p>
        )}
      </div>
    )
  }
  if (isEditing) {
    return (
      <div className="-mx-3 min-w-0 sm:mx-0">
        <SermonEditor
          form={form}
          initialView="notes"
          onSave={(data) => updateMutation.mutate(data)}
          onCancel={() => setIsEditing(false)}
          isSaving={updateMutation.isPending}
          error={
            updateMutation.isError
              ? 'Failed to update sermon. Your notes are still here — please try again.'
              : undefined
          }
          saveLabel="Save Changes"
        />
      </div>
    )
  }
  return (
    <div className="min-w-0 space-y-6">
      <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-2 sm:gap-4">
          <Button
            variant="ghost"
            size="icon"
            className="shrink-0"
            aria-label="Back to sermons"
            onClick={() => router.push('/sermons')}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <h2 className="flex items-start gap-2 text-2xl font-semibold [overflow-wrap:anywhere]">
              <Church className="mt-1 h-6 w-6 shrink-0" />
              {sermon.title}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">
              {sermon.pastor} · {sermon.campus}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 self-end sm:self-auto">
          <Button variant="outline" onClick={handleEdit}>
            <Pencil className="mr-1 h-4 w-4" />
            Edit Notes
          </Button>
          <Button variant="destructive" onClick={() => setDeleteDialogOpen(true)}>
            <Trash2 className="mr-1 h-4 w-4" />
            Delete
          </Button>
        </div>
      </div>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary" className="capitalize">
            {SERVICE_TYPE_LABELS[sermon.service_type]}
          </Badge>
          <span className="text-sm text-muted-foreground">
            {sermon.date ? format(parseISO(sermon.date), 'EEEE, MMMM d, yyyy') : ''}
          </span>
        </div>
        <Card>
          <CardHeader className="p-4 sm:p-6">
            <CardTitle className="text-lg">Sermon Notes</CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4 sm:px-6 sm:pb-6">
            <div className="rich-content whitespace-pre-wrap [overflow-wrap:anywhere]">
              <HtmlContent html={sermon.content} linkifyVerses />
            </div>
          </CardContent>
        </Card>
      </div>
      <DeleteDialog
        isOpen={deleteDialogOpen}
        title="Delete Sermon"
        description={`Are you sure you want to delete "${sermon.title}"? This action cannot be undone.`}
        onConfirm={() => deleteMutation.mutate()}
        onCancel={() => setDeleteDialogOpen(false)}
        isLoading={deleteMutation.isPending}
        error={deleteMutation.isError ? 'Failed to delete sermon. Please try again.' : null}
      />
    </div>
  )
}
