'use client'

import { useEffect } from 'react'
import { useAuth } from '@/components/providers/pocketbase-provider'
import { scheduleSync } from '@/lib/sync-scheduler'
import { useOnline } from './use-bible-note-library'

export function useSyncQueue(account: string, queue: string, revisions: readonly (string | undefined)[],
  run: () => Promise<void>, interval = 10_000) {
  const { isAuthenticated } = useAuth()
  const online = useOnline()
  // Compare revision values across renders so draft-only writes do not wake the queue.
  const pending = revisions.length ? JSON.stringify(revisions) : undefined
  useEffect(() => {
    if (account && online && isAuthenticated && pending) {
      return scheduleSync(window, JSON.stringify([account, queue]), interval, run)
    }
  }, [account, queue, pending, run, interval, online, isAuthenticated])
}
