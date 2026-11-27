'use client'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ThemeProvider } from 'next-themes'
import { PocketBaseProvider, useAuth } from './pocketbase-provider'
import { BibleNoteSyncProvider } from './bible-note-sync-provider'

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <PocketBaseProvider>
        <AccountQueries>{children}</AccountQueries>
      </PocketBaseProvider>
    </ThemeProvider>
  )
}

function AccountQueries({ children }: { children: React.ReactNode }) {
  const { user } = useAuth()
  return <AccountQueryClient key={user?.id ?? 'signed-out'}>{children}</AccountQueryClient>
}

function AccountQueryClient({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 5 * 60 * 1000,
        gcTime: 30 * 60 * 1000,
        refetchOnWindowFocus: false,
        // Bound worst-case latency: 3 default retries + exponential backoff
        // made a failing/unreachable backend feel like ~7s hangs per query.
        retry: 1,
      },
    },
  }))
  useEffect(() => () => queryClient.clear(), [queryClient])

  return (
    <QueryClientProvider client={queryClient}>
      <BibleNoteSyncProvider>{children}</BibleNoteSyncProvider>
    </QueryClientProvider>
  )
}
