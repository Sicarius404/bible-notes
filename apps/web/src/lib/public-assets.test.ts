import assert from 'node:assert/strict'
import test from 'node:test'

// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { isPublicAsset } from './public-assets.ts'

test('allows PWA manifest, service worker and icons', () => {
  const allowed = [
    '/manifest.json',
    '/manifest-dev.json',
    '/manifest.webmanifest',
    '/sw.js',
    '/icon.svg',
    '/dev-icon.svg',
    '/apple-touch-icon.png',
    '/dev-apple-touch-icon.png',
    '/favicon.ico',
    '/icons/icon-192.png',
    '/icons/icon-maskable-512.png',
    '/icons/dev-icon-maskable-512.png',
    '/workbox-5194662c.js',
  ]
  for (const pathname of allowed) {
    assert.equal(isPublicAsset(pathname), true, pathname)
  }
})

test('does not allow app routes, API routes or lookalike paths', () => {
  const denied = [
    '/',
    '/bible-notes',
    '/bible-notes/abc',
    '/settings',
    '/api/collections',
    '/icons-secret/x.png',
    '/manifest.json.bak',
    '/sw.js.map',
  ]
  for (const pathname of denied) {
    assert.equal(isPublicAsset(pathname), false, pathname)
  }
})
