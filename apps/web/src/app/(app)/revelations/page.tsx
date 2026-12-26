'use client'

import { useEffect, useRef, useState } from 'react'
import Link from '@/components/navigation/offline-link'
import CollectionRecovery from '@/components/forms/collection-recovery'
import { useCollectionList } from '@/hooks/use-offline-collection'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { format, parseISO } from 'date-fns'
import { listRevelations, deleteRevelation } from '@bible-notes/pocketbase-client'
import { getContentPreview, type Revelation } from '@bible-notes/shared'
import CollectionEditor, { CollectionWorkStatus } from '@/components/forms/collection-editor'
import { useCollectionWork } from '@/hooks/use-offline-collection'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardContent } from '@/components/ui/card'
import { Search, Plus, ChevronLeft, ChevronRight, Pencil, Trash2 } from 'lucide-react'
import { useDebounce } from '@/hooks/use-debounce'
import MobileSearchBar from '@/components/navigation/mobile-search-bar'
import DeleteDialog from '@/components/delete-dialog'
import type { FilterConfig } from '@/components/navigation/filter-sheet'

const filterConfig: FilterConfig[] = [
  { key: 'date_from', label: 'From Date', type: 'date' },
  { key: 'date_to', label: 'To Date', type: 'date' },
]

export default function RevelationsPage() {
  const queryClient = useQueryClient()
  const [page, setPage] = useState(1)
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [search, setSearch] = useState('')
  const debouncedSearch = useDebounce(search, 300)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [deleteId, setDeleteId] = useState<string | null>(null)

  const handleMobileSearch = (query: string) => {
    setSearch(query)
    setPage(1)
  }

  const handleMobileFilter = (filters: Record<string, string>) => {
    setDateFrom(filters.date_from || '')
    setDateTo(filters.date_to || '')
    setPage(1)
  }

  const filters = { page, per_page: 10, date_from: dateFrom, date_to: dateTo, search: debouncedSearch }
  const { data, recovery, isLoading, status, canUseServer, local } = useCollectionList('revelations', filters, () => listRevelations(filters))

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteRevelation(id),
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

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    setPage(1)
  }

  const confirmDelete = (id: string) => {
    setDeleteId(id)
  }

  const handleDelete = () => {
    if (deleteId) {
      deleteMutation.mutate(deleteId)
    }
  }

  return (
    <div className="space-y-6">
      <p role="status" className="text-sm text-muted-foreground">{status}</p>
      <CollectionRecovery collection="revelations" links={recovery} />
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-2xl font-semibold">Revelations</h2>
          <p className="text-muted-foreground">Quick thoughts and spiritual insights</p>
        </div>
      </div>

      <QuickJot />

      <div className="md:hidden">
        <MobileSearchBar
          onSearchChange={handleMobileSearch}
          onFilterChange={handleMobileFilter}
          filterConfig={filterConfig}
          placeholder="Search revelations..."
        />
      </div>

      {/* Filters */}
      <div className="hidden md:block">
        <Card>
          <CardContent className="p-6">
            <form onSubmit={handleSearch} className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <Input
                  type="date"
                  placeholder="From date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                />
              </div>
              <div>
                <Input
                  type="date"
                  placeholder="To date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                />
              </div>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Search content..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-9"
                />
              </div>
            </form>
          </CardContent>
        </Card>
      </div>

      {/* List */}
      {isLoading ? (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Card key={i} className="animate-pulse">
              <CardContent className="p-4">
                <div className="h-4 bg-muted rounded w-1/4 mb-2" />
                <div className="h-3 bg-muted rounded w-full" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : data?.items.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center">
            <p className="text-muted-foreground">No revelations found.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {data?.items.map((revelation: Revelation) => (
            <Card key={revelation.id} className="group">
              <CardContent className="p-4">
                {editingId === revelation.id || (editingId !== revelation.id + ':closed' &&
                    !!(local.data?.work[revelation.id]?.draft || local.data?.work[revelation.id]?.conflict)) ? (
                  <CollectionEditor collection="revelations" id={revelation.id} note={revelation}
                    close={() => setEditingId(revelation.id + ':closed')} />
                ) : (
                  <div>
                    <div className="flex items-start justify-between gap-4">
                      <Link href={`/revelations/${revelation.id}`} className="flex-1 min-w-0">
                        <p className="text-sm text-muted-foreground line-clamp-3">
                          {getContentPreview(revelation.content, 220) || 'No content'}
                        </p>
                      </Link>
                      <div className="flex items-center gap-1 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100 transition-opacity">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          aria-label="Edit revelation"
                          onClick={() => setEditingId(revelation.id)}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-destructive"
                          disabled={!canUseServer || !!local.data?.work[revelation.id]?.queued}
                          aria-label="Delete revelation"
                          onClick={() => confirmDelete(revelation.id)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground mt-2">
                      {format(parseISO(revelation.date), 'MMMM d, yyyy')}
                    </p>
                    <CollectionWorkStatus collection="revelations" id={revelation.id} />
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Pagination */}
      {data && data.totalPages > 1 && (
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

      {/* Delete Confirmation */}
      <DeleteDialog
        isOpen={!!deleteId}
        title="Delete Revelation"
        description="Are you sure you want to delete this revelation? This action cannot be undone."
        onConfirm={handleDelete}
        onCancel={() => setDeleteId(null)}
        isLoading={deleteMutation.isPending}
        error={deleteMutation.isError ? 'Failed to delete revelation. Please try again.' : null}
      />
    </div>
  )
}


function QuickJot() {
  const editor = useCollectionWork('revelations', 'new')
  const input = useRef<HTMLInputElement>(null)
  // Use a fragment so installed shortcuts share the cached Revelations page.
  useEffect(() => {
    if (editor.isPending) return
    function focusQuickJot() {
      if (window.location.hash !== '#quick-jot') return
      input.current?.focus({ preventScroll: true })
      input.current?.scrollIntoView({ block: 'start' })
    }
    focusQuickJot()
    window.addEventListener('hashchange', focusQuickJot)
    return () => window.removeEventListener('hashchange', focusQuickJot)
  }, [editor.isPending])
  if (editor.isPending) return null
  return <QuickJotInput inputRef={input} key={editor.work?.saved?.updated_at ?? 'initial'} editor={editor} />
}

function QuickJotInput({ editor, inputRef }: {
  editor: ReturnType<typeof useCollectionWork>
  inputRef: React.Ref<HTMLInputElement>
}) {
  const { work, persist } = editor
  const [content, setContent] = useState(work?.draft?.values.content ?? work?.next?.values.content ?? work?.queued?.values.content ?? '')
  const [error, setError] = useState(false)
  const [saving, setSaving] = useState(false)
  const values = (text: string) => ({ content: text, date: format(new Date(), 'yyyy-MM-dd') })
  return <Card><CardContent className="space-y-3 p-4 sm:p-6">
    <form className="flex gap-3" onSubmit={(event) => {
      event.preventDefault()
      if (!content.trim()) return
      const submitted = content
      setSaving(true)
      void persist(values(submitted), null, 'create').then(
        () => { setError(false); setContent((current) => current === submitted ? '' : current) }, () => setError(true),
      ).finally(() => setSaving(false))
    }}>
      <Input ref={inputRef} id="quick-jot" placeholder="Jot down a revelation..." aria-label="Jot down a revelation" value={content}
        onChange={(event) => {
          setContent(event.target.value)
          void persist(values(event.target.value), null, 'draft').catch(() => setError(true))
        }} className="min-w-0 flex-1 scroll-mt-[calc(env(safe-area-inset-top)+6rem)] text-base" />
      <Button type="submit" disabled={saving || !content.trim()}><Plus className="mr-2 h-4 w-4" />Add</Button>
    </form>
    {error && <p role="alert" className="text-sm text-destructive">Couldn’t store this revelation on the device.</p>}
    <CollectionWorkStatus collection="revelations" id="new" />
  </CardContent></Card>
}
