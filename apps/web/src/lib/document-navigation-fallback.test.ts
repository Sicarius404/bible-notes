import { test } from 'node:test'
import assert from 'node:assert/strict'
// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { cachedNavigationShell, createDocumentFallback, DOCUMENT_FALLBACK_MS } from './document-navigation-fallback.ts'

const origin = 'https://bible.example'
const from = origin + '/bible-notes'
const href = '/bible-notes/abcdefghijklmno'

test('maps only covered app document routes to known cache entries', () => {
  assert.equal(cachedNavigationShell(href, from), '/bible-notes/offline')
  assert.equal(cachedNavigationShell('/sermons/new', from), '/sermons/new')
  assert.equal(cachedNavigationShell('/', from), '/')
  assert.equal(cachedNavigationShell('/settings?other=1', from), null)
  assert.equal(cachedNavigationShell('/login', from), null)
  assert.equal(cachedNavigationShell('/bible-notes#same', from), null)
  assert.equal(cachedNavigationShell('//other.example/sermons', from), null)
})

function harness(lookup = async (_path: string) => true) {
  let url = from
  let queued: (() => Promise<void>) | undefined
  const navigated: string[] = []
  const fallback = createDocumentFallback({
    currentUrl: () => url,
    shellIsCached: lookup,
    navigate: (path) => { navigated.push(path) },
    schedule: (run, delay) => {
      assert.equal(delay, DOCUMENT_FALLBACK_MS)
      queued = run
      return 1 as unknown as ReturnType<typeof setTimeout>
    },
    cancel: () => { queued = undefined },
  })
  return { fallback, navigated, setUrl: (next: string) => { url = next }, fire: async () => { await queued?.() } }
}

test('stalled route opens the cached document only when a worker controls navigation', async () => {
  const paths: string[] = []
  const t = harness(async (path) => { paths.push(path); return true })
  t.fallback(href, false)
  await t.fire()
  assert.deepEqual(t.navigated, [])
  t.fallback(href, true)
  await t.fire()
  assert.deepEqual(paths, ['/bible-notes/offline'])
  assert.deepEqual(t.navigated, [href])
})

test('normal route completion or unavailable shell prevents a document reload', async () => {
  const completed = harness()
  completed.fallback(href, true)
  completed.setUrl(origin + href)
  await completed.fire()
  assert.deepEqual(completed.navigated, [])

  const unavailable = harness(async () => false)
  unavailable.fallback(href, true)
  await unavailable.fire()
  assert.deepEqual(unavailable.navigated, [])
})

test('a newer click invalidates a fallback even during its cache lookup', async () => {
  let resolve!: (cached: boolean) => void
  const t = harness(() => new Promise<boolean>((ready) => { resolve = ready }))
  t.fallback(href, true)
  const firing = t.fire()
  t.fallback('/login', true)
  resolve(true)
  await firing
  assert.deepEqual(t.navigated, [])
})
