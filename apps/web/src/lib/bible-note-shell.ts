export const BIBLE_NOTE_SHELL_CACHE = 'bible-note-shell'

export async function prepareBibleNoteShell() {
  if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator) || !('caches' in window)) return

  await navigator.serviceWorker.ready
  const cache = await caches.open(BIBLE_NOTE_SHELL_CACHE)

  // These pages render account-independent HTML. Note data goes straight to PocketBase.
  await Promise.all(['/', '/bible-notes', '/bible-notes/new'].map(async (path) => {
    const response = await fetch(path, { redirect: 'error', cache: 'no-store' })
    if (response.ok && !response.redirected && response.headers.get('content-type')?.startsWith('text/html')) {
      await cache.put(path, response)
    }
  }))
}
