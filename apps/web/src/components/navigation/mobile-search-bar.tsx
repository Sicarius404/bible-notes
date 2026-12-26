'use client'

import { useRef, useState } from 'react'
import { Search, X, SlidersHorizontal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import FilterSheet, { type FilterConfig, type FilterState } from './filter-sheet'

interface MobileSearchBarProps {
  onSearchChange: (query: string) => void
  onFilterChange?: (filters: FilterState) => void
  filterConfig?: FilterConfig[]
  placeholder?: string
}

export default function MobileSearchBar({
  onSearchChange,
  onFilterChange,
  filterConfig,
  placeholder = 'Search...',
}: MobileSearchBarProps) {
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [filterSheetOpen, setFilterSheetOpen] = useState(false)
  const [filterValues, setFilterValues] = useState<FilterState>({})

  const handleClear = () => {
    setQuery('')
    onSearchChange('')
  }

  const handleFilterChange = (values: FilterState) => {
    setFilterValues(values)
    onFilterChange?.(values)
  }

  const hasFilters = filterConfig && filterConfig.some((f) => filterValues[f.key])

  return (
    <div className="flex min-w-0 items-center gap-2">
      <form
        role="search"
        className="relative min-w-0 flex-1"
        onSubmit={(event) => {
          event.preventDefault()
          onSearchChange(query.trim())
          input.current?.blur()
        }}
      >
        <Input
          ref={input}
          enterKeyHint="search"
          aria-label={placeholder}
          placeholder={placeholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            if (!event.target.value) onSearchChange('')
          }}
          className="h-11 pl-3 pr-[5.5rem] text-base"
        />
        {query && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute right-11 top-0 h-11 w-11"
            aria-label="Clear search"
            onClick={handleClear}
          >
            <X className="h-4 w-4" />
          </Button>
        )}
        <Button type="submit" variant="ghost" size="icon" className="absolute right-0 top-0 h-11 w-11" aria-label="Search">
          <Search className="h-5 w-5" />
        </Button>
      </form>
      {filterConfig && filterConfig.length > 0 && (
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setFilterSheetOpen(true)}
          aria-label="Filters"
          className={hasFilters ? 'text-primary' : ''}
        >
          <SlidersHorizontal className="h-5 w-5" />
        </Button>
      )}
      {filterConfig && filterConfig.length > 0 && (
        <FilterSheet
          isOpen={filterSheetOpen}
          onClose={() => setFilterSheetOpen(false)}
          filters={filterConfig}
          values={filterValues}
          onChange={handleFilterChange}
        />
      )}
    </div>
  )
}
