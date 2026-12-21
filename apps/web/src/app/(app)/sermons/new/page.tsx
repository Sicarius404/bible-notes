'use client'

import { useState } from 'react'
import { createBibleNoteId } from '@/lib/offline-bible-note-sync'
import { useRouter } from 'next/navigation'
import CollectionEditor from '@/components/forms/collection-editor'
import { openNotePage } from '@/components/navigation/offline-link'

export default function Page() {
  const router = useRouter()
  const [id] = useState(createBibleNoteId)
  return <div className="min-w-0 space-y-4">
    <h2 className="text-2xl font-semibold">New Sermon</h2>
    <CollectionEditor collection="sermons" id={id}
      onCreated={() => openNotePage('/sermons', router.push)}
      close={() => openNotePage('/sermons', router.push)} />
  </div>
}
