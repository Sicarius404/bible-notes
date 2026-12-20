'use client'

import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import Link from '@/components/navigation/offline-link'
import CollectionRecovery from '@/components/forms/collection-recovery'
import { useCollectionList } from '@/hooks/use-offline-collection'
import { format, parseISO } from 'date-fns'
import { listSmallGroupNotes, deleteSmallGroupNote } from '@bible-notes/pocketbase-client'
import { getContentPreview, type SmallGroupNote } from '@bible-notes/shared'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { useDebounce } from '@/hooks/use-debounce'
import { Plus, Search, ChevronLeft, ChevronRight, Users, Trash2 } from 'lucide-react'
import MobileSearchBar from '@/components/navigation/mobile-search-bar'
import DeleteDialog from '@/components/delete-dialog'
import type { FilterConfig } from '@/components/navigation/filter-sheet'

const filterConfig: FilterConfig[] = [
  { key: 'topic', label: 'Topic', type: 'text' },
  { key: 'date_from', label: 'From Date', type: 'date' },
  { key: 'date_to', label: 'To Date', type: 'date' },
]

export default function SmallGroupsPage() {
  const [topic, setTopic] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const perPage = 10
  const debouncedTopic = useDebounce(topic, 300)
  const debouncedSearch = useDebounce(search, 300)

  const queryClient = useQueryClient()

  const filters = {
    topic: debouncedTopic, date_from: dateFrom, date_to: dateTo,
    search: debouncedSearch, page, per_page: perPage,
  }
  const { data, recovery, isLoading, status, canUseServer, local } = useCollectionList('small_group_notes', filters, () => listSmallGroupNotes(filters))

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteSmallGroupNote(id),
    onSuccess: async (_, id) => {
      await local.change((state) => {
        const records = { ...state.records }
        delete records[id]
        return { ...state, records, library: state.library?.filter((note) => note.id !== id) ?? null }
      })
      setDeleteId(null)
      void queryClient.invalidateQueries({ queryKey: ['collection-list'] })
    },
  })

  const handleSearch = () => {
    setPage(1)
  }

  const handleMobileSearch = (query: string) => {
    setSearch(query)
    setPage(1)
  }

  const handleMobileFilter = (filters: Record<string, string>) => {
    setTopic(filters.topic || '')
    setDateFrom(filters.date_from || '')
    setDateTo(filters.date_to || '')
    setPage(1)
  }

  const handleDelete = () => {
    if (deleteId) {
      deleteMutation.mutate(deleteId)
    }
  }

  const truncate = (text: string, maxLength: number) => {
    if (text.length <= maxLength) return text
    return text.slice(0, maxLength) + '...'
  }

  return (
    <div className="space-y-6">
      <p role="status" className="text-sm text-muted-foreground">{status}</p>
      <CollectionRecovery collection="small_group_notes" links={recovery} />
      <div className="flex items-center justify-between">
        <h2 className="text-2xl font-semibold">Small Groups</h2>
        <div className="flex items-center gap-2">
          <div className="md:hidden">
            <MobileSearchBar
              onSearchChange={handleMobileSearch}
              onFilterChange={handleMobileFilter}
              filterConfig={filterConfig}
              placeholder="Search notes..."
            />
          </div>
          <Button asChild>
            <Link href="/small-groups/new">
              <Plus className="h-4 w-4 mr-1" />
              New Note
            </Link>
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="hidden md:block">
        <Card>
          <CardContent className="p-6 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="space-y-2">
                <Label htmlFor="topic">Topic</Label>
                <Input
                  id="topic"
                  placeholder="Search by topic..."
                  value={topic}
                  onChange={(e) => { setTopic(e.target.value); setPage(1) }}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="dateFrom">From Date</Label>
                <Input
                  id="dateFrom"
                  type="date"
                  value={dateFrom}
                  onChange={(e) => { setDateFrom(e.target.value); setPage(1) }}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="dateTo">To Date</Label>
                <Input
                  id="dateTo"
                  type="date"
                  value={dateTo}
                  onChange={(e) => { setDateTo(e.target.value); setPage(1) }}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="search">Search Content</Label>
                <div className="flex gap-2">
                  <Input
                    id="search"
                    placeholder="Full-text search..."
                    value={search}
                    onChange={(e) => { setSearch(e.target.value); setPage(1) }}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleSearch() }}
                  />
                  <Button size="icon" variant="outline" onClick={handleSearch}>
                    <Search className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* List */}
      <div className="space-y-3">
        {isLoading && (
          <div className="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Card key={i} className="animate-pulse">
                <CardContent className="p-4">
                  <div className="h-5 bg-muted rounded w-1/3 mb-2" />
                  <div className="h-4 bg-muted rounded w-1/4 mb-3" />
                  <div className="h-3 bg-muted rounded w-full" />
                </CardContent>
              </Card>
            ))}
          </div>
        )}
        {!isLoading && data?.items.length === 0 && (
          <Card>
            <CardContent className="p-8 text-center">
              <Users className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
              <p className="text-muted-foreground">No small group notes yet.</p>
              <Link href="/small-groups/new">
                <Button variant="outline" className="mt-4">
                  <Plus className="h-4 w-4 mr-2" />
                  Create your first note
                </Button>
              </Link>
            </CardContent>
          </Card>
        )}
        {data?.items.map((note: SmallGroupNote) => (
          <div key={note.id} className="group relative">
            <Link href={`/small-groups/${note.id}`} className="block">
              <Card className="hover:border-primary/50 transition-colors cursor-pointer">
                <CardContent className="p-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <h3 className="font-semibold text-base">{note.topic}</h3>
                        <Badge variant="secondary">{format(parseISO(note.date), 'MMM d, yyyy')}</Badge>
                      </div>
                      <p className="text-sm text-muted-foreground flex items-center gap-1">
                        <Users className="h-3 w-3" />
                        {truncate(note.attendees, 60)}
                      </p>
                      <p className="text-sm text-muted-foreground mt-1">
                        {getContentPreview(note.content, 160) || 'No content'}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </Link>
            <Button
              variant="ghost"
              size="icon"
              className="absolute top-2 right-2 h-8 w-8 text-destructive opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 transition-opacity bg-card/80 z-10"
              disabled={!canUseServer || !!local.data?.work[note.id]?.queued}
              aria-label="Delete note"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setDeleteId(note.id)
              }}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        ))}
      </div>

      {/* Pagination */}
      {data && data.totalPages > 1 && (
        <div className="flex items-center justify-between">
          <div className="text-sm text-muted-foreground">
            Page {data.page} of {data.totalPages} ({data.totalItems} total)
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
              disabled={page >= data.totalPages}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
      <DeleteDialog
        isOpen={!!deleteId}
        title="Delete Small Group Note"
        description="Are you sure you want to delete this small group note? This action cannot be undone."
        onConfirm={handleDelete}
        onCancel={() => setDeleteId(null)}
        isLoading={deleteMutation.isPending}
        error={deleteMutation.isError ? 'Failed to delete note. Please try again.' : null}
      />
    </div>
  )
}
