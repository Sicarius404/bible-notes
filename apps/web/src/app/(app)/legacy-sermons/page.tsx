'use client'

import { useState } from 'react'
import Link from '@/components/navigation/offline-link'
import CollectionRecovery from '@/components/forms/collection-recovery'
import { useCollectionList } from '@/hooks/use-offline-collection'
import { format, parseISO } from 'date-fns'
import { listLegacySermons } from '@bible-notes/pocketbase-client'
import { getContentPreview } from '@bible-notes/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent } from '@/components/ui/card'
import { useDebounce } from '@/hooks/use-debounce'

export default function LegacySermonsPage() {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const query = useDebounce(search, 300)
  const filters = { search: query, page }
  const { data, recovery, isLoading, status } = useCollectionList('legacy_sermons', filters, () => listLegacySermons(query, page))
  return <div className="space-y-6">
    <div><h2 className="text-2xl font-semibold">Legacy Sermons</h2><p className="text-muted-foreground">Sermon notes from the past. Imported dates are the dates the notes were created.</p></div>
    <nav aria-label="Sermon sections" className="flex gap-2 border-b pb-2">
      <Button variant="ghost" asChild><Link href="/sermons">Sermons</Link></Button>
      <Button variant="secondary" asChild><Link href="/legacy-sermons" aria-current="page">Legacy Sermons</Link></Button>
    </nav>
    <p role="status" className="text-sm text-muted-foreground">{status}</p>
    <CollectionRecovery collection="legacy_sermons" links={recovery} />
    <Input aria-label="Search legacy sermons" placeholder="Search title, notes, pastor or campus..." value={search} onChange={(e) => { setSearch(e.target.value); setPage(1) }} />
    {isLoading && <p>Loading legacy sermons...</p>}

    {data?.items.length === 0 && <p className="text-muted-foreground">No legacy sermons found. Import your notes in Settings.</p>}
    <div className="space-y-3">{data?.items.map((sermon) => <Link className="block" href={`/legacy-sermons/${sermon.id}`} key={sermon.id}>
      <Card className="hover:border-primary/50 transition-colors"><CardContent className="p-4 space-y-1">
        <div className="flex justify-between gap-3"><h3 className="font-medium">{sermon.title}</h3><span className="text-xs text-muted-foreground shrink-0">{format(parseISO(sermon.date), 'MMM d, yyyy')}</span></div>
        <p className="text-sm text-muted-foreground">{sermon.pastor} · {sermon.campus} · {sermon.service_type === 'unknown' ? 'Unknown service' : sermon.service_type}</p>
        <p className="text-sm text-muted-foreground line-clamp-2">{getContentPreview(sermon.content, 180)}</p>
      </CardContent></Card>
    </Link>)}</div>
    {data && data.totalPages > 1 && <div className="flex items-center justify-between"><p className="text-sm text-muted-foreground">Page {page} of {data.totalPages} ({data.totalItems} total)</p><div className="flex gap-2"><Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button><Button variant="outline" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>Next</Button></div></div>}
  </div>
}
