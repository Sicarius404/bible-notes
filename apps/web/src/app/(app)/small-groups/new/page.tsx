'use client'

import { useRouter } from 'next/navigation'
import CollectionEditor from '@/components/forms/collection-editor'
import { openNotePage } from '@/components/navigation/offline-link'

export default function Page() {
  const router = useRouter()
  return <div className="min-w-0 space-y-4">
    <h2 className="text-2xl font-semibold">New Small Group Note</h2>
    <CollectionEditor collection="small_group_notes" id="new"
      onCreated={(id) => openNotePage(`/small-groups/${id}`, router.push)}
      close={() => openNotePage('/small-groups', router.push)} />
  </div>
}
