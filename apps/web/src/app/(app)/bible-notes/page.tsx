'use client'

import { useState, useCallback } from 'react'
import Link from '@/components/navigation/offline-link'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { format, parseISO } from 'date-fns'
import { listBibleNotes, deleteBibleNote } from '@bible-notes/pocketbase-client'
import { getContentPreview, type BibleNote } from '@bible-notes/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent } from '@/components/ui/card'
import { badgeVariants } from '@/components/ui/badge'
import {
  Search,
  Plus,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Trash2,
  BookOpen,
} from 'lucide-react'
import { useDebounce } from '@/hooks/use-debounce'
import MobileSearchBar from '@/components/navigation/mobile-search-bar'
import DeleteDialog from '@/components/delete-dialog'
import type { FilterConfig } from '@/components/navigation/filter-sheet'
import { useBibleNoteAccount, useBibleNoteLibrary, useOnline } from '@/hooks/use-bible-note-library'
import { searchBibleNoteLibrary } from '@/lib/offline-bible-note-library'
import { forgetDeletedBibleNote, useBibleNoteEdits } from '@/hooks/use-bible-note-edits'
import { useBibleNoteSync } from '@/components/providers/bible-note-sync-provider'
import { withRequestTimeout } from '@/lib/request-timeout'
import { useAuth } from '@/components/providers/pocketbase-provider'

const filterConfig: FilterConfig[] = [
  { key: 'verse_ref', label: 'Verse Reference', type: 'text' },
  { key: 'date_from', label: 'From Date', type: 'date' },
  { key: 'date_to', label: 'To Date', type: 'date' },
]

export default function BibleNotesPage() {
  const [page, setPage] = useState(1)
  const [verseRef, setVerseRef] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [search, setSearch] = useState('')
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const debouncedSearch = useDebounce(search, 300)
  const debouncedVerseRef = useDebounce(verseRef, 300)
  const account = useBibleNoteAccount()
  const online = useOnline()
  const { isAuthenticated } = useAuth()
  const canUseServer = online && isAuthenticated
  const library = useBibleNoteLibrary()
  const { data: edits } = useBibleNoteEdits()
  const creations = useBibleNoteSync()?.creations
  const pendingCreates = Object.entries(creations ?? {}).filter(([, entry]) => entry.draft || entry.queued || entry.conflictId)
  const filters = { page, per_page: 10, verse_ref: debouncedVerseRef, date_from: dateFrom, date_to: dateTo, search: debouncedSearch }

  const toggleExpand = useCallback((id: string) => {
    setExpandedId((prev) => (prev === id ? null : id))
  }, [])

  const remote = useQuery({
    queryKey: ['bible-notes', account, filters],
    queryFn: ({ signal }) => withRequestTimeout(signal, 10_000, (requestSignal) =>
      listBibleNotes(filters, { signal: requestSignal, requestKey: null })),
    retry: false,
    enabled: !!account && canUseServer,
  })
  const local = library.notes && searchBibleNoteLibrary(library.notes, filters)
  const data = (canUseServer ? remote.data ?? local : local) ?? undefined
  const listed = new Set(data?.items.map((note) => note.id))
  const localWork = Object.entries(edits ?? {}).filter(([id, edit]) =>
    !!(edit.draft || edit.queued || edit.competingSave || Object.keys(edit.otherDrafts ?? {}).length) && (edit.conflict?.server === null || edit.originalDeleted || !listed.has(id)),
  )
  const isLoading = !data && (library.loading || (canUseServer && remote.isLoading))

  const queryClient = useQueryClient()

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteBibleNote(id),
    onSuccess: async (_, id) => {
      await forgetDeletedBibleNote(queryClient, account, id)
      setDeleteId(null)
    },
  })

  const handleSearchChange = (query: string) => {
    setSearch(query)
    setPage(1)
  }

  const handleFilterChange = (filters: Record<string, string>) => {
    setVerseRef(filters.verse_ref || '')
    setDateFrom(filters.date_from || '')
    setDateTo(filters.date_to || '')
    setPage(1)
  }

  const handleDelete = () => {
    if (deleteId) {
      deleteMutation.mutate(deleteId)
    }
  }

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    setPage(1)
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h2 className="text-2xl font-semibold">Bible Notes</h2>
          <p className="text-muted-foreground">Your personal Bible study notes</p>
        </div>
        <div className="flex items-center justify-between gap-2 md:justify-end">
          <div className="md:hidden">
            <MobileSearchBar
              onSearchChange={handleSearchChange}
              onFilterChange={handleFilterChange}
              filterConfig={filterConfig}
              placeholder="Search notes..."
            />
          </div>
          <Button asChild>
            <Link href="/bible-notes/new#new">
              <Plus className="h-4 w-4 mr-2" />
              New Note
            </Link>
          </Button>
        </div>
      </div>

      <p role="status" className="text-sm text-muted-foreground">
        {library.status}
      </p>
      {pendingCreates.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-semibold">New notes on this device</h3>
          <ul className="space-y-2">
            {pendingCreates.map(([key, entry]) => (
              <li key={key}>
                <Link href={entry.conflictId && !entry.draft ? `/bible-notes/${entry.conflictId}` : `/bible-notes/new#draft=${key}`}
                  prefetch={false} className="text-primary underline">
                  {entry.draft?.title || entry.next?.values.title || entry.queued?.values.title || 'Untitled draft'}
                </Link>
                <span className="ml-2 text-xs text-muted-foreground">
                  {entry.needsAttention || entry.conflictId ? 'Needs attention' : entry.queued ? 'Waiting to sync' : 'Local draft'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {localWork.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-semibold">Other local work</h3>
          <ul className="space-y-2">
            {localWork.map(([id, edit]) => (
              <li key={id}>
                <Link href={`/bible-notes/${id}`} prefetch={false} className="text-primary underline">
                  {edit.draft?.title || edit.next?.values.title || edit.queued?.values.title || Object.values(edit.otherDrafts ?? {})[0]?.values.title || edit.base.title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Filters */}
      <div className="hidden md:block">
        <Card>
          <CardContent className="p-4">
            <form onSubmit={handleSearch} className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search verse refs..."
                  value={verseRef}
                  onChange={(e) => { setVerseRef(e.target.value); setPage(1) }}
                  className="pl-9"
                />
              </div>
              <div>
                <Input
                  type="date"
                  placeholder="From date"
                  value={dateFrom}
                  onChange={(e) => { setDateFrom(e.target.value); setPage(1) }}
                />
              </div>
              <div>
                <Input
                  type="date"
                  placeholder="To date"
                  value={dateTo}
                  onChange={(e) => { setDateTo(e.target.value); setPage(1) }}
                />
              </div>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search content..."
                  value={search}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  className="pl-9"
                />
              </div>
            </form>
          </CardContent>
        </Card>
      </div>

      {/* Notes List */}
      {isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Card key={i} className="animate-pulse">
              <CardContent className="p-4">
                <div className="h-4 bg-muted rounded w-1/3 mb-2" />
                <div className="h-3 bg-muted rounded w-1/4 mb-3" />
                <div className="h-3 bg-muted rounded w-full" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : !data || (canUseServer && remote.isError && !data.items.length && !library.isComplete) ? (
        <div className="space-y-2">
          <p role="status">{canUseServer ? 'Couldn’t load Bible Notes.' : 'No Bible Notes have been downloaded to this device.'}</p>
          {canUseServer && <Button variant="outline" onClick={() => { void remote.refetch() }}>Retry</Button>}
        </div>
      ) : data.items.length === 0 ? (
        <Card className="border-dashed border-2 border-border/80 bg-gradient-to-b from-card/40 to-transparent shadow-sm backdrop-blur-sm">
          <CardContent className="p-12 text-center flex flex-col items-center justify-center">
            <div className="h-12 w-12 rounded-full bg-primary/10 text-primary flex items-center justify-center mb-4 ring-8 ring-primary/5 animate-in zoom-in-75 duration-500">
              <BookOpen className="h-6 w-6" />
            </div>
            <h3 className="font-semibold text-lg mb-1">
              {filters.search || filters.verse_ref || filters.date_from || filters.date_to ? 'No matching notes' : 'No notes recorded yet'}
            </h3>
            <p className="text-muted-foreground text-sm max-w-sm mb-6">
              Start documenting your spiritual journey, study insights, and personal revelations.
            </p>
            <Link href="/bible-notes/new#new">
              <Button className="hover:scale-[1.02] active:scale-95 transition-all duration-200 shadow-md shadow-primary/20">
                <Plus className="h-4 w-4 mr-2" />
                Create your first note
              </Button>
            </Link>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {data?.items.filter((note) => !edits?.[note.id]?.originalDeleted).map((note: BibleNote, index: number) => {
            const isExpanded = expandedId === note.id
            const edit = edits?.[note.id]
            const pending = edit?.competingSave || edit?.needsAttention ? 'Needs attention'
              : edit?.queued ? 'Waiting to sync' : edit?.draft || Object.keys(edit?.otherDrafts ?? {}).length ? 'Local draft' : ''
            return (
              <div
                key={note.id}
                className="group relative animate-in fade-in slide-in-from-bottom-3 duration-500"
                style={{ animationDelay: `${index * 50}ms`, animationFillMode: 'both' }}
              >
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute top-2 right-2 h-8 w-8 text-destructive opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 transition-opacity bg-card/80 z-10"
                  aria-label="Delete note"
                  disabled={!canUseServer}
                  onClick={(e) => {
                    e.stopPropagation()
                    setDeleteId(note.id)
                  }}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
                <Card className="bg-card/60 backdrop-blur-sm transition-all duration-300 hover:border-primary/50 hover:shadow-lg">
                  <CardContent className="p-4">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      aria-label={`${isExpanded ? 'Collapse' : 'Expand'} note ${note.title || 'Untitled Note'}`}
                      className="w-full rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                      onClick={() => toggleExpand(note.id)}
                    >
                      <span className="flex items-center justify-between">
                        <span className="flex-1 min-w-0">
                          <span className="block font-semibold text-base truncate">
                            {note.title || 'Untitled Note'}
                          </span>
                          {pending && <span className="block text-xs text-muted-foreground">{pending}</span>}
                          <span className="flex flex-wrap items-center gap-2 mt-1">
                            {note.verse_refs.map((ref) => (
                              <span key={ref} className={badgeVariants({ variant: 'secondary' })}>
                                {ref}
                              </span>
                            ))}
                            <span className="text-xs text-muted-foreground">
                              {format(parseISO(note.date), 'MMM d, yyyy')}
                            </span>
                          </span>
                        </span>
                        {isExpanded ? (
                          <ChevronUp
                            aria-hidden="true"
                            className="h-5 w-5 text-muted-foreground shrink-0 ml-2"
                          />
                        ) : (
                          <ChevronDown
                            aria-hidden="true"
                            className="h-5 w-5 text-muted-foreground shrink-0 ml-2"
                          />
                        )}
                      </span>
                    </button>
                    {isExpanded && (
                      <div className="mt-4 space-y-3 pt-4 border-t border-border/50">
                        <p className="text-sm text-muted-foreground line-clamp-4">
                          {getContentPreview(note.content, 260) || 'No content'}
                        </p>
                        <Button asChild variant="outline" size="sm" className="w-full sm:w-auto">
                          <Link prefetch={false} href={`/bible-notes/${note.id}`}>View Full Note</Link>
                        </Button>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            )
          })}
        </div>
      )}

      {/* Pagination */}
      {data && (data.totalPages > 1 || page > 1) && (
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">
            Page {data.page} of {data.totalPages} ({data.totalItems} total)
          </p>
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

      {/* Delete Dialog */}
      <DeleteDialog
        isOpen={!!deleteId}
        title="Delete Bible Note"
        description="Are you sure you want to delete this note? This action cannot be undone."
        onConfirm={handleDelete}
        onCancel={() => setDeleteId(null)}
        isLoading={deleteMutation.isPending}
        error={deleteMutation.isError ? 'Failed to delete note. Please try again.' : null}
      />
    </div>
  )
}
