'use client'

import { use } from 'react'
import CollectionDetail from '@/components/forms/collection-detail'

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  return <CollectionDetail collection="small_group_notes" id={use(params).id} label="Small Group Note" />
}
