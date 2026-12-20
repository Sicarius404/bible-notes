export const BIBLE_NOTE_SHELL_CACHE = 'bible-note-shell'

export function prepareBibleNoteShell() {
  return prepareNoteShells(['/', '/bible-notes', '/bible-notes/new', '/bible-notes/offline'])
}

export async function prepareNoteShells(paths: string[]) {
  if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator) || !('caches' in window)) return false

  await navigator.serviceWorker.ready
  const cache = await caches.open(BIBLE_NOTE_SHELL_CACHE)

  // These pages render account-independent HTML. Note data goes straight to PocketBase.
  const prepared = await Promise.all(paths.map(async (path) => {
    try {
      const response = await fetch(path, { redirect: 'error', cache: 'no-store' })
      if (response.ok && !response.redirected && response.headers.get('content-type')?.startsWith('text/html')) {
        await cache.put(path, response)
      }
    } catch {
      // The shell from an earlier online session can still be used.
    }
    const shell = await cache.match(path, { ignoreVary: true })
    if (!shell) return false
    const document = new DOMParser().parseFromString(await shell.text(), 'text/html')
    const assets = Array.from(document.querySelectorAll('script[src^="/_next/static/"], link[href^="/_next/static/"]'),
      (element) => element.getAttribute('src') ?? element.getAttribute('href') ?? '',
    )
    // Workbox stores precached assets under URLs with a revision query parameter.
    return assets.length > 0 && (await Promise.all(assets.map((asset) =>
      caches.match(asset, { ignoreSearch: true, ignoreVary: true }),
    ))).every(Boolean)
  }))
  return prepared.every(Boolean)
}
