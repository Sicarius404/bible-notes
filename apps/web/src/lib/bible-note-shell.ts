import { withRequestTimeout } from './request-timeout'

export const BIBLE_NOTE_SHELL_CACHE = 'bible-note-shell'

export function prepareBibleNoteShell() {
  return prepareNoteShells(['/', '/bible-notes', '/bible-notes/new', '/bible-notes/offline'])
}

export async function offlineShellIsReady(path: string, lookup?: (url: string) => Promise<boolean>) {
  if (!('caches' in window)) return false
  const cache = await caches.open(BIBLE_NOTE_SHELL_CACHE)
  const shell = await cache.match(path, { ignoreVary: true })
  if (!shell) return false
  const document = new DOMParser().parseFromString(await shell.text(), 'text/html')
  const assets = Array.from(document.querySelectorAll('script[src^="/_next/static/"], link[href^="/_next/static/"]'),
    (element) => element.getAttribute('src') ?? element.getAttribute('href') ?? '',
  )
  const check = lookup ?? ((asset: string) => caches.match(asset, { ignoreSearch: true, ignoreVary: true }).then(Boolean))
  return assets.length > 0 && (await Promise.all(assets.map(check))).every(Boolean)
}

export async function prepareNoteShells(paths: string[]) {
  if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator) || !('caches' in window)) return false

  await navigator.serviceWorker.ready
  const cache = await caches.open(BIBLE_NOTE_SHELL_CACHE)

  const checks = new Map<string, Promise<boolean>>()
  function available(asset: string) {
    // Workbox stores precached assets under URLs with a revision query parameter.
    let check = checks.get(asset)
    if (!check) {
      check = caches.match(asset, { ignoreSearch: true, ignoreVary: true }).then(Boolean)
      checks.set(asset, check)
    }
    return check
  }

  const ready = (path: string) => offlineShellIsReady(path, available)

  // Reuse complete shells on launch instead of competing with the user's
  // navigation and queued saves for network connections.
  const prepared = await Promise.all(paths.map(async (path) => {
    if (await ready(path)) return true
    try {
      return await withRequestTimeout(undefined, 15_000, async signal => {
        const response = await fetch(path, { redirect: 'error', cache: 'no-store', signal })
        if (!response.ok || response.redirected || !response.headers.get('content-type')?.startsWith('text/html')) return false
        await cache.put(path, response)
        return ready(path)
      })
    } catch {
      // Retry when the connection or service worker changes.
    }
    return false
  }))
  return prepared.every(Boolean)
}
