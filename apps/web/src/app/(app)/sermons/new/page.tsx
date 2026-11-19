'use client'

import { useRouter } from 'next/navigation'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { format } from 'date-fns'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { createSermon } from '@bible-notes/pocketbase-client'
import { sermonSchema } from '@bible-notes/shared'
import SermonEditor, { type SermonFormData } from '@/components/forms/sermon-editor'

export default function NewSermonPage() {
  const router = useRouter()
  const queryClient = useQueryClient()
  const form = useForm<SermonFormData>({
    resolver: zodResolver(sermonSchema),
    defaultValues: {
      date: format(new Date(), 'yyyy-MM-dd'),
      title: '',
      pastor: '',
      campus: '',
      service_type: 'morning',
      content: '',
    },
  })

  const createMutation = useMutation({
    mutationFn: createSermon,
    onSuccess: (data) => {
      form.reset(data)
      queryClient.invalidateQueries({ queryKey: ['sermons'] })
      router.push(`/sermons/${data.id}`)
    },
  })

  return (
    <div className="-mx-3 min-w-0 space-y-2 sm:mx-0">
      <h2 className="text-xl font-semibold sm:text-2xl">New Sermon</h2>
      <SermonEditor
        form={form}
        onSave={(data) => createMutation.mutate(data)}
        onCancel={() => router.push('/sermons')}
        isSaving={createMutation.isPending}
        error={
          createMutation.isError
            ? 'Failed to save sermon. Your notes are still here — please try again.'
            : undefined
        }
        saveLabel="Save Sermon"
      />
    </div>
  )
}
