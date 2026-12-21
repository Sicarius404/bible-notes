'use client'

import Link from 'next/link'
import type { ComponentProps } from 'react'
import { useOnline } from '@/hooks/use-bible-note-library'
import { offlineShellIsReady } from '@/lib/bible-note-shell'
import { createDocumentFallback } from '@/lib/document-navigation-fallback'

const scheduleDocumentFallback = createDocumentFallback({
  currentUrl: () => window.location.href,
  shellIsCached: offlineShellIsReady,
  navigate: (href) => window.location.assign(href),
  schedule: (run, delay) => setTimeout(() => { void run() }, delay),
  cancel: (timer) => clearTimeout(timer),
})

function fallbackIfStalled(href: string) {
  // A failed Next client request does not reach Workbox's document fallback.
  // Use it only if an ordinary in-app navigation is still waiting.
  if (/^\/(bible-notes|sermons|small-groups|revelations|legacy-sermons)\/[^/]+/.test(window.location.pathname)) return
  scheduleDocumentFallback(href, !!navigator.serviceWorker?.controller && 'caches' in window)
}

export default function OfflineLink({ href, prefetch, ...props }: Omit<ComponentProps<'a'>, 'href' | 'ref'> & { href: string; prefetch?: boolean }) {
  const online = useOnline()
  return online
    ? <Link href={href} prefetch={prefetch} onNavigate={() => fallbackIfStalled(href)} {...props} />
    : <a href={href} {...props} />
}

export function openNotePage(path: string, push: (path: string) => void) {
  if (navigator.onLine) {
    fallbackIfStalled(path)
    push(path)
  } else {
    window.location.assign(path)
  }
}
