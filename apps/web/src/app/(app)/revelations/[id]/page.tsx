'use client'

import { use } from 'react'
import CollectionDetail from '@/components/forms/collection-detail'

export default function Page({ params }: { params: Promise<{ id: string }> }) {
  return <CollectionDetail collection="revelations" id={use(params).id} label="Revelation" />
}
