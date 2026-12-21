/**
 * Paths that must stay reachable without authentication for the PWA to work
 * (manifest, service worker, icons) and for browser metadata requests.
 *
 * Keep this list in sync with `apps/web/public` and the `next-pwa` output.
 */
const PUBLIC_FILES = new Set([
  '/manifest.json',
  '/manifest-dev.json',
  '/manifest.webmanifest',
  '/sw.js',
  '/icon.svg',
  '/dev-icon.svg',
  '/apple-touch-icon.png',
  '/dev-apple-touch-icon.png',
  '/favicon.ico',
  '/robots.txt',
])

const PUBLIC_PREFIXES = ['/icons/', '/workbox-', '/swe-worker-']

export function isPublicAsset(pathname: string): boolean {
  if (PUBLIC_FILES.has(pathname)) return true
  return PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}
