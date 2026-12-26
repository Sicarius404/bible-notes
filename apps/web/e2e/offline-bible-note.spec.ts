import { randomUUID } from 'node:crypto'
import { expect, test, type Page, type Route } from '@playwright/test'
import PocketBase, { getTokenPayload } from 'pocketbase'

const pocketbaseUrl = process.env.NEXT_PUBLIC_POCKETBASE_URL || 'http://127.0.0.1:8180'
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(pocketbaseUrl).hostname)) {
  throw new Error('Run this workflow against a local test PocketBase database.')
}

// Playwright serializes this function into the page, including on reload.
function observeCollectionWrites(mark: 'draft-write' | 'pending-draft' | 'collection-write' | 'deletion-refreshed') {
  const put = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (value, key) {
    if (this.name === 'offline-collections') {
      const group = String(key).includes('small_group_notes')
      if (mark === 'draft-write' && String(key).includes('sermons') && Object.values(value.work).some(item =>
          !!(item as { draft?: unknown; drafts?: Record<string, unknown> }).draft ||
          Object.keys((item as { drafts?: Record<string, unknown> }).drafts ?? {}).length > 0)) {
        performance.mark(mark)
      } else if (mark === 'pending-draft' && group &&
        Object.values(value.work).some(item => !!(item as { draft?: unknown }).draft ||
          Object.keys((item as { drafts?: Record<string, unknown> }).drafts ?? {}).length > 0)) {
        performance.mark(mark)
      } else if (mark === 'collection-write' || (mark === 'deletion-refreshed' && group && !value.library.length)) {
        this.transaction.addEventListener('complete', () => performance.mark(mark))
      }
    }
    return put.call(this, value, key)
  }
}

async function testAccount() {
  const pb = new PocketBase(pocketbaseUrl)
  const email = `bib8-${randomUUID()}@example.com`
  const password = randomUUID()
  await pb.collection('users').create({ email, password, passwordConfirm: password, name: 'Offline workflow' })
  await pb.collection('users').authWithPassword(email, password)
  return { pb, email, password }
}

async function loginAs(page: Page, { email, password }: Pick<Awaited<ReturnType<typeof testAccount>>, 'email' | 'password'>) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign In', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
}

async function signIn(page: Page, prepare?: (pb: PocketBase) => Promise<unknown>) {
  const account = await testAccount()
  await prepare?.(account.pb)
  await loginAs(page, account)
  return account.pb
}

test('Wi-Fi only gates library transfers while a cellular Save still syncs', async ({ page, context }) => {
  await context.addInitScript(() => {
    const connection = Object.assign(new EventTarget(), { type: 'cellular' })
    Object.defineProperty(navigator, 'connection', { configurable: true, value: connection })
    window.addEventListener('fixture-network-type', (event) => {
      connection.type = (event as CustomEvent<string>).detail
      connection.dispatchEvent(new Event('change'))
    })
  })
  let downloads = 0
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (request.method() === 'GET' && url.pathname === '/api/collections/bible_notes/records' &&
      url.searchParams.has('skipTotal')) downloads++
  })
  const ready = page.getByRole('status').filter({ hasText: /^Bible Notes available offline$/ })
  await signIn(page)
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Wi-Fi and mobile data' })).toBeChecked()
  await expect(ready).toBeVisible()
  expect(downloads).toBeGreaterThan(0)
  await page.getByRole('radio', { name: 'Wi-Fi only' }).check()
  await expect(page.getByRole('button', { name: 'Hard Reset & Refresh' })).toBeDisabled()
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click()

  const second = await testAccount()
  downloads = 0
  await loginAs(page, second)
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('radio', { name: 'Wi-Fi only' })).toBeChecked()
  await expect(page.getByRole('status').filter({ hasText: /^Waiting for Wi-Fi to download Bible Notes$/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Download now' })).toHaveCount(0)
  await page.getByRole('link', { name: 'Home', exact: true }).click()
  await page.getByRole('link', { name: 'New Note', exact: true }).click()
  await page.getByLabel('Title', { exact: true }).fill('Submitted over cellular')
  await page.getByLabel('Verse References').fill('John 3:16')
  await page.getByLabel('Verse References').press('Enter')
  await page.getByRole('textbox', { name: 'Write your notes here...' }).fill('Cellular save.')
  await page.getByRole('button', { name: 'Save Note', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible()
  expect(await second.pb.collection('bible_notes').getFullList()).toHaveLength(1)
  expect(downloads).toBe(0)

  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-network-type', { detail: 'unknown' })))
  await expect(page.getByText(/Connect to Wi-Fi before downloading/)).toBeVisible()
  await expect(ready).toHaveCount(0)
  expect(downloads).toBe(0)
  await page.getByRole('button', { name: 'Download now' }).click()
  await expect(ready).toBeVisible()
  await expect(page.getByRole('button', { name: 'Refresh offline library' })).toBeVisible()
  for (const label of ['Sermons', 'Small Groups', 'Revelations', 'Legacy Sermons']) {
    await expect(page.getByText(`${label} available offline`, { exact: true })).toBeVisible()
  }
  const manualDownloads = downloads
  expect(manualDownloads).toBeGreaterThan(0)

  await page.evaluate(() => window.dispatchEvent(new CustomEvent('fixture-network-type', { detail: 'wifi' })))
  await expect.poll(() => downloads).toBeGreaterThan(manualDownloads)
})

test('recovers expired offline work and syncs only after the original account returns', async ({ page, context }) => {
  const original = await testAccount()
  const other = await testAccount()
  const notes = original.pb.collection('bible_notes')
  const note = await notes.create({
    title: 'Private study note',
    date: '2026-11-27',
    verse_refs: ['John 14:27'],
    content: '<p>Private observations.</p>',
    user_id: original.pb.authStore.record?.id,
  })
  const notePath = `/bible-notes/${note.id}`
  await loginAs(page, original)
  await page.getByRole('link', { name: 'Bible Notes', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Bible Notes available offline$/ })).toBeVisible()

  await context.setOffline(true)
  const { exp } = getTokenPayload(original.pb.authStore.token)
  await page.clock.setFixedTime(new Date((Number(exp) + 60) * 1000))
  await page.reload()
  await expect(page.getByRole('link', { name: 'Sign in again to sync' })).toBeVisible()
  await page.getByRole('button', { name: 'Expand note Private study note' }).click()
  await page.getByRole('link', { name: 'View Full Note' }).click()
  await expect(page.getByRole('link', { name: 'Sign in again to sync' })).toHaveAttribute(
    'href', `/login?redirect=${encodeURIComponent(notePath)}`,
  )
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByLabel('Title', { exact: true }).fill('Private queued edit')
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Waiting to sync$/ })).toBeVisible()
  await page.getByLabel('Title', { exact: true }).fill('Private unsubmitted draft')
  await expect(page.getByText('Local draft', { exact: true })).toBeVisible()

  const writes: string[] = []
  page.on('request', (request) => {
    if (request.url().endsWith('/offline-save')) writes.push(request.url())
  })
  await context.setOffline(false)
  await expect(page.getByRole('link', { name: 'Sign in again to sync' })).toBeVisible()
  expect((await notes.getOne(note.id)).title).toBe('Private study note')
  expect(writes).toHaveLength(0)

  // A second open document must also hide the remembered account on sign-out.
  await context.setOffline(true)
  const remembered = await context.newPage()
  await remembered.goto(notePath)
  await expect(remembered.getByLabel('Title', { exact: true })).toHaveValue('Private unsubmitted draft')
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Sign in to Bible Notes' })).toBeVisible()
  await expect(remembered.getByRole('heading', { name: 'Sign in to Bible Notes' })).toBeVisible()
  await expect(remembered.getByText('Private unsubmitted draft')).toHaveCount(0)

  await page.clock.setFixedTime(new Date())
  await context.setOffline(false)
  await loginAs(page, other)
  await expect(remembered.getByRole('heading', { name: 'Note Not Found' })).toBeVisible()
  await page.getByRole('link', { name: 'Bible Notes', exact: true }).click()
  await expect(page.getByText('No notes recorded yet')).toBeVisible()
  expect(await other.pb.collection('bible_notes').getFullList()).toHaveLength(0)
  expect((await notes.getOne(note.id)).title).toBe('Private study note')

  await page.getByRole('button', { name: 'Sign Out', exact: true }).click()
  await loginAs(page, original)
  await page.goto(notePath)
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible()
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Private unsubmitted draft')
  expect((await notes.getOne(note.id)).title).toBe('Private queued edit')
})

test('logs in with a new password after the server revokes a cached token without losing queued edits', async ({ page, context }) => {
  const account = await testAccount()
  const { pb, email, password } = account
  const owner = pb.authStore.record!.id
  const note = await pb.collection('bible_notes').create({
    title: 'Before password change', date: '2026-11-27',
    verse_refs: ['John 14:27'], content: '<p>Offline observations.</p>', user_id: owner,
  })
  await loginAs(page, account)
  await page.getByRole('link', { name: 'Bible Notes', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Bible Notes available offline$/ })).toBeVisible()
  await page.goto(`/bible-notes/${note.id}`)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await context.setOffline(true)
  await page.getByLabel('Title', { exact: true }).fill('Queued through password change')
  await page.getByRole('button', { name: 'Save Changes' }).click()
  await expect(page.getByText('Waiting to sync', { exact: true })).toBeVisible()

  const newPassword = randomUUID()
  await pb.collection('users').update(owner, {
    oldPassword: password, password: newPassword, passwordConfirm: newPassword,
  })
  const cachedToken = await page.evaluate(() => JSON.parse(localStorage.getItem('pocketbase_auth')!).token as string)
  const denied = await fetch(`${pocketbaseUrl}/api/collections/bible_notes/records/${note.id}`, {
    headers: { Authorization: cachedToken },
  })
  expect(denied.status).toBe(401)
  const fresh = new PocketBase(pocketbaseUrl)
  await fresh.collection('users').authWithPassword(email, newPassword)
  expect((await fresh.collection('bible_notes').getOne(note.id)).title).toBe('Before password change')

  await context.setOffline(false)
  const authRequests: Array<string | undefined> = []
  page.on('request', request => {
    if (request.url().endsWith('/auth-with-password')) authRequests.push(request.headers().authorization)
  })
  await loginAs(page, { email, password: newPassword })
  expect(authRequests).toEqual([undefined])
  await expect.poll(async () => (await fresh.collection('bible_notes').getOne(note.id)).title)
    .toBe('Queued through password change')
  expect(await fresh.collection('bible_notes').getFullList()).toHaveLength(1)
})

test('recovers an offline Bible Note and syncs it once after a lost response', async ({ context, page }) => {
  const pb = await signIn(page)
  await page.getByRole('link', { name: 'Bible Notes', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Bible Notes available offline$/ })).toBeVisible()

  await context.setOffline(true)
  await page.close()
  const editor = await context.newPage()
  await editor.goto('/')
  await editor.getByRole('link', { name: 'New Note', exact: true }).click()

  await editor.getByLabel('Title', { exact: true }).fill('Peter steps out of the boat')
  await editor.getByLabel('Date', { exact: true }).fill('2026-11-26')
  const verses = editor.getByLabel('Verse References')
  await verses.fill('Matthew 14:29')
  await verses.press('Enter')
  await verses.fill('Matthew 14:30')
  await editor.getByRole('textbox', { name: 'Write your notes here...' }).fill('Peter walks toward Jesus.')
  await expect(editor.getByRole('status').filter({ hasText: /^Local draft$/ })).toBeVisible()

  await editor.reload()
  await expect(editor.getByLabel('Title', { exact: true })).toHaveValue('Peter steps out of the boat')
  await expect(editor.getByLabel('Date', { exact: true })).toHaveValue('2026-11-26')
  await expect(editor.getByRole('button', { name: 'Remove Matthew 14:29' })).toBeVisible()
  await expect(verses).toHaveValue('Matthew 14:30')
  await expect(editor.getByRole('textbox', { name: 'Write your notes here...' })).toHaveText('Peter walks toward Jesus.')

  await context.setOffline(false)
  await expect(editor.getByRole('status').filter({ hasText: /^Local draft$/ })).toBeVisible()
  expect(await pb.collection('bible_notes').getFullList()).toHaveLength(0)
  await context.setOffline(true)
  await editor.getByRole('button', { name: 'Save Note', exact: true }).click()
  await expect(editor.getByRole('status').filter({ hasText: /^Waiting to sync$/ })).toBeVisible()
  await editor.getByRole('textbox', { name: 'Write your notes here...' }).fill('Peter keeps his eyes on Jesus.')
  await editor.getByRole('button', { name: 'Save Note', exact: true }).click()
  await expect(editor.getByRole('button', { name: 'Save Note', exact: true })).toBeDisabled()
  await expect(editor.getByRole('status').filter({ hasText: /^Waiting to sync$/ })).toBeVisible()
  await editor.close()

  const waiting = await context.newPage()
  await waiting.goto('/bible-notes/new')
  await expect(waiting.getByRole('status').filter({ hasText: /^Waiting to sync$/ })).toBeVisible()
  await expect(waiting.getByRole('textbox', { name: 'Write your notes here...' })).toHaveText('Peter keeps his eyes on Jesus.')
  await waiting.getByLabel('Title', { exact: true }).fill('A follow-up thought')
  await expect(waiting.getByText('Local draft', { exact: true })).toBeVisible()

  const createUrl = `${pocketbaseUrl}/api/bible-notes/*/offline-create`
  let responseDropped = false
  const dropResponse = async (route: Route) => {
    if (route.request().method() !== 'POST' || responseDropped) {
      await route.continue()
      return
    }
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    await route.abort('connectionreset')
    responseDropped = true
  }
  await context.route(createUrl, dropResponse)
  await context.setOffline(false)
  await expect.poll(() => responseDropped).toBe(true)
  await expect.poll(async () => (await pb.collection('bible_notes').getFullList()).length).toBe(1)
  await expect(waiting.getByRole('status').filter({ hasText: /^Waiting to sync$/ })).toBeVisible()
  // The draft can be submitted again, but must stay local unless Save is clicked.
  await expect(waiting.getByRole('button', { name: 'Save Note', exact: true })).toBeEnabled()
  await waiting.close()
  await context.unroute(createUrl, dropResponse)

  const reopened = await context.newPage()
  await reopened.goto('/bible-notes/new')
  await expect(reopened.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible()
  await expect(reopened.getByLabel('Title', { exact: true })).toHaveValue('A follow-up thought')
  await expect(reopened.getByText('Local draft', { exact: true })).toBeVisible()

  const notes = await pb.collection('bible_notes').getFullList()
  expect(notes).toHaveLength(1)
  expect(notes[0]).toMatchObject({
    title: 'Peter steps out of the boat',
    date: '2026-11-26 00:00:00.000Z',
    verse_refs: ['Matthew 14:29'],
    content: '<p>Peter keeps his eyes on Jesus.</p>',
  })
  await expect(reopened.getByRole('link', { name: 'View saved note' })).toHaveAttribute('href', `/bible-notes/${notes[0].id}`)
})

test('finds and opens a never-viewed Bible Note after an offline launch', async ({ context, page }) => {
  const pb = await signIn(page, (client) => client.collection('bible_notes').create({
    title: 'A promise to remember',
    date: '2026-10-01',
    verse_refs: ['Genesis 12:2'],
    content: '<p>A blessing for the nations.</p>',
    user_id: client.authStore.record?.id,
  }))
  const note = await pb.collection('bible_notes').getFirstListItem('title = "A promise to remember"')
  await page.getByRole('link', { name: 'Bible Notes', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Bible Notes available offline$/ })).toBeVisible()
  await context.setOffline(true)
  await page.close()

  const reopened = await context.newPage()
  await reopened.goto('/bible-notes')
  await reopened.getByPlaceholder('Search content...').fill('blessing for the nations')
  await reopened.getByRole('button', { name: 'Expand note A promise to remember' }).click()
  await reopened.getByRole('link', { name: 'View Full Note' }).click()
  await expect(reopened).toHaveURL(new RegExp(`/bible-notes/${note.id}$`))
  await expect(reopened.getByRole('heading', { name: 'A promise to remember' })).toBeVisible()
  await expect(reopened.getByText('A blessing for the nations.', { exact: true })).toBeVisible()
  await reopened.reload()
  await expect(reopened.getByRole('heading', { name: 'A promise to remember' })).toBeVisible()

  await reopened.getByRole('button', { name: 'Edit', exact: true }).click()
  await expect(reopened.getByLabel('Date', { exact: true })).toHaveValue('2026-10-01')
  await expect(reopened.getByRole('button', { name: 'Remove Genesis 12:2' })).toBeVisible()
  await reopened.getByLabel('Title', { exact: true }).fill('A promise for the nations')
  await expect(reopened.getByRole('status').filter({ hasText: /^Local draft$/ })).toBeVisible()
  await reopened.reload()
  await expect(reopened.getByLabel('Title', { exact: true })).toHaveValue('A promise for the nations')

  const save = reopened.getByRole('button', { name: 'Save Changes', exact: true })
  const waiting = reopened.getByRole('status').filter({ hasText: /^Waiting to sync$/ })
  await save.click()
  await expect(waiting).toBeVisible()
  await reopened.getByLabel('Title', { exact: true }).fill('A promise that reaches the nations')
  await save.click()
  await expect(save).toBeDisabled()
  await expect(waiting).toBeVisible()
  await reopened.getByLabel('Title', { exact: true }).fill('A thought for later')
  await expect(reopened.getByText('Local draft', { exact: true })).toBeVisible()
  await reopened.close()

  const restored = await context.newPage()
  await restored.goto(`/bible-notes/${note.id}`)
  await expect(restored.getByLabel('Title', { exact: true })).toHaveValue('A thought for later')
  await context.setOffline(false)
  await expect(restored.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible()
  expect((await pb.collection('bible_notes').getOne(note.id)).title).toBe('A promise that reaches the nations')
  await expect(restored.getByLabel('Title', { exact: true })).toHaveValue('A thought for later')
})

test('compares another server edit before keeping the queued save', async ({ page, context }) => {
  const pb = await signIn(page, (client) => client.collection('bible_notes').create({
    title: 'Original note',
    date: '2026-10-01',
    verse_refs: ['Genesis 12:2'],
    content: '<p>A blessing for the nations.</p>',
    user_id: client.authStore.record?.id,
  }))
  const note = await pb.collection('bible_notes').getFirstListItem('title = "Original note"')
  await page.getByRole('link', { name: 'Bible Notes', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Bible Notes available offline$/ })).toBeVisible()
  await page.goto(`/bible-notes/${note.id}`)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await context.setOffline(true)
  await page.getByLabel('Title', { exact: true }).fill('My queued edit')
  await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Waiting to sync$/ })).toBeVisible()
  await pb.collection('bible_notes').update(note.id, { title: 'Edit from another device' })
  await context.setOffline(false)
  await expect(page.getByRole('status').filter({ hasText: /^Needs attention$/ })).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Title', { exact: true })).toBeHidden()
  await page.getByText('Note editor', { exact: true }).click()
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('My queued edit')
  expect((await pb.collection('bible_notes').getOne(note.id)).title).toBe('Edit from another device')
  const comparison = page.getByRole('region', { name: 'Resolve sync conflict' })
  await expect(comparison.getByText('My queued edit', { exact: true })).toBeVisible()
  await expect(comparison.getByText('Edit from another device', { exact: true })).toBeVisible()
  await pb.collection('bible_notes').update(note.id, { title: 'A further server change' })
  await page.getByLabel('Title', { exact: true }).fill('Newer local draft')
  await comparison.getByRole('button', { name: 'Keep local version' }).click()
  await expect(comparison.getByText('A further server change', { exact: true })).toBeVisible()
  expect((await pb.collection('bible_notes').getOne(note.id)).title).toBe('A further server change')
  await comparison.getByRole('button', { name: 'Keep local version' }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible()
  expect((await pb.collection('bible_notes').getOne(note.id)).title).toBe('My queued edit')
  await page.reload()
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Newer local draft')
})

test('a stale open editor cannot submit against a newer revision synced by another tab', async ({ page, context }) => {
  const pb = await signIn(page, (client) => client.collection('bible_notes').create({
    title: 'Before either edit',
    date: '2026-10-01',
    verse_refs: ['Genesis 12:2'],
    content: '<p>A blessing for the nations.</p>',
    user_id: client.authStore.record?.id,
  }))
  const note = await pb.collection('bible_notes').getFirstListItem('title = "Before either edit"')
  const url = `/bible-notes/${note.id}`
  await page.goto(url)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()

  const second = await context.newPage()
  await second.goto(url)
  await second.getByRole('button', { name: 'Edit', exact: true }).click()
  await second.getByLabel('Title', { exact: true }).fill('A newer revision')
  await second.getByRole('button', { name: 'Save Changes', exact: true }).click()
  await expect(second.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible()
  await second.close()

  await page.getByLabel('Title', { exact: true }).fill('The stale editor changes')
  await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Needs attention$/ })).toBeVisible()
  await page.getByRole('button', { name: 'Keep server version' }).click()
  await expect(page.getByRole('heading', { name: 'A newer revision' })).toBeVisible()
  expect((await pb.collection('bible_notes').getOne(note.id)).title).toBe('A newer revision')
})

for (const choice of ['Keep deletion', 'Save as a new note'] as const) {
  test(`${choice} after another device deletes a note with a queued save`, async ({ page, context }) => {
    const pb = await signIn(page, (client) => client.collection('bible_notes').create({
      title: 'A note about peace',
      date: '2026-11-27',
      verse_refs: ['John 14:27'],
      content: '<p>Peace I leave with you.</p>',
      user_id: client.authStore.record?.id,
    }))
    const note = await pb.collection('bible_notes').getFirstListItem('title = "A note about peace"')
    await page.getByRole('link', { name: 'Bible Notes', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Bible Notes available offline$/ })).toBeVisible()
    await page.goto(`/bible-notes/${note.id}`)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await context.setOffline(true)
    await page.getByLabel('Title', { exact: true }).fill('A submitted thought')
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Waiting to sync$/ })).toBeVisible()
    await page.getByLabel('Title', { exact: true }).fill('A separate draft on peace')
    await expect(page.getByText('Local draft', { exact: true })).toBeVisible()
    await pb.collection('bible_notes').delete(note.id)
    await context.setOffline(false)

    const conflict = page.getByRole('region', { name: 'Bible Note deleted on another device' })
    await expect(conflict.getByText('A submitted thought', { exact: true })).toBeVisible()
    let replacementResponseDropped = false
    if (choice === 'Save as a new note') {
      await context.route(`${pocketbaseUrl}/api/bible-notes/*/offline-create`, async (route) => {
        if (route.request().method() !== 'POST' || replacementResponseDropped) {
          await route.continue()
          return
        }
        expect((await route.fetch()).ok()).toBe(true)
        await route.abort('connectionreset')
        replacementResponseDropped = true
      })
    }
    await conflict.getByRole('button', { name: choice, exact: true }).click()
    if (choice === 'Keep deletion') {
      await expect(page.getByRole('heading', { name: 'Local draft from a deleted note' })).toBeVisible()
      await page.getByRole('link', { name: 'Bible Notes', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Expand note A note about peace' })).toHaveCount(0)
      await page.getByRole('link', { name: 'A separate draft on peace' }).click()
      await expect(page.getByLabel('Title', { exact: true })).toHaveValue('A separate draft on peace')
      expect(await pb.collection('bible_notes').getFullList()).toHaveLength(0)
    } else {
      await expect.poll(() => replacementResponseDropped).toBe(true)
      await page.reload()
      await page.getByRole('link', { name: 'Open saved note' }).click()
      await expect(page.getByLabel('Title', { exact: true })).toHaveValue('A separate draft on peace')
      const notes = await pb.collection('bible_notes').getFullList()
      expect(notes).toHaveLength(1)
      expect(notes[0].id).not.toBe(note.id)
      expect(notes[0].title).toBe('A submitted thought')
    }
  })
}

test('an online Save submits immediately', async ({ page }) => {
  const pb = await signIn(page)
  await page.getByRole('link', { name: 'New Note', exact: true }).click()
  await page.getByLabel('Title', { exact: true }).fill('A note written online')
  await page.getByLabel('Verse References').fill('John 3:16')
  await page.getByLabel('Verse References').press('Enter')
  await page.getByRole('textbox', { name: 'Write your notes here...' }).fill('Online content.')
  const create = page.waitForResponse((response) =>
    response.url().startsWith(`${pocketbaseUrl}/api/bible-notes/`) && response.url().endsWith('/offline-create') &&
    response.request().method() === 'POST' && response.ok(),
    { timeout: 5_000 },
  )
  await page.getByRole('button', { name: 'Save Note', exact: true }).click()
  await create
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible()
  expect(await pb.collection('bible_notes').getFullList()).toHaveLength(1)
})

const offlineAreas = [
  { collection: 'sermons', path: '/sermons', label: 'Sermons', field: 'Title',
    values: { title: 'Never opened sermon', pastor: 'Pastor A', campus: 'North', service_type: 'evening' } },
  { collection: 'small_group_notes', path: '/small-groups', label: 'Small Groups', field: 'Topic',
    values: { topic: 'Never opened group', attendees: 'Anna, Bea' } },
  { collection: 'revelations', path: '/revelations', label: 'Revelations', field: '',
    values: {} },
  { collection: 'legacy_sermons', path: '/legacy-sermons', label: 'Legacy Sermons', field: 'Title',
    values: { title: 'Never opened legacy sermon', pastor: 'Pastor B', campus: 'South', service_type: 'unknown', source_id: 'import-1' } },
] as const

for (const area of offlineAreas) {
  test(`${area.label} opens never-visited notes and recovers offline work through a conflict`, async ({ page, context }) => {
    const account = await testAccount()
    const records = account.pb.collection(area.collection)
    const original = await records.create({
      ...area.values, date: '2026-11-27', content: '<p>Never opened on this device</p>',
      user_id: account.pb.authStore.record?.id,
    })
    await loginAs(page, account)
    await page.getByRole('link', { name: 'Settings', exact: true }).click()
    await expect(page.getByText(`${area.label} available offline`, { exact: true })).toBeVisible()
    const url = `${area.path}/${original.id}`
    await context.setOffline(true)
    await page.goto(area.path)
    await page.locator(`a[href="${url}"]`).click()
    await expect(page.getByText('Never opened on this device', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /^Edit(?: Notes)?$/ }).click()
    const content = page.getByRole('textbox', { name: area.collection === 'sermons' ? /Sermon notes/ : 'Write something...' })
    await content.fill('Local queued version')
    if (area.collection === 'sermons') {
      await page.getByRole('button', { name: 'Details' }).click()
      await page.getByLabel('Title').fill('Local sermon title')
      await page.getByRole('button', { name: 'Back to notes' }).click()
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(page).toHaveURL(/\/sermons$/)
      await page.locator(`a[href="${url}"]`).click()
    } else {
      if (area.field) await page.getByLabel(area.field, { exact: true }).fill('Local note heading')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
    }
    await expect(page.getByRole('status').filter({ hasText: area.collection === 'sermons'
      ? /^Saved on device · Waiting to sync$/ : /^Queued to sync$/ })).toBeVisible()
    await content.fill('Draft after explicit save')
    if (area.collection === 'sermons') await page.evaluate(() => window.dispatchEvent(new Event('pagehide')))
    await expect(page.getByText('Newer draft on this device')).toBeVisible()
    await page.close()
    const reopened = await context.newPage()
    await reopened.goto(url)
    const reopenedContent = reopened.getByRole('textbox', { name: area.collection === 'sermons' ? /Sermon notes/ : 'Write something...' })
    await expect(reopenedContent).toHaveText('Draft after explicit save')
    expect((await records.getOne(original.id)).content).toContain('Never opened on this device')

    await records.update(original.id, { content: '<p>Newer server version</p>' })
    await context.setOffline(false)
    await expect(reopened.getByRole('heading', { name: 'Resolve sync conflict' })).toBeVisible()
    await expect(reopened.getByText('Local queued version', { exact: true })).toBeVisible()
    await expect(reopened.getByText('Newer server version', { exact: true })).toBeVisible()
    await reopened.getByRole('button', { name: 'Keep local version' }).click()
    await expect(reopened.getByRole('status').filter({ hasText: /^Draft on device$/ })).toBeVisible()
    await expect(reopenedContent).toHaveText('Draft after explicit save')
    const saved = await records.getOne(original.id)
    expect(saved.content).toContain('Local queued version')
    if (area.collection === 'legacy_sermons') expect(saved.source_id).toBe('import-1')
    if (area.collection === 'sermons') {
      expect(saved).toMatchObject({ title: 'Local sermon title', pastor: 'Pastor A', campus: 'North', service_type: 'evening' })
    }
  })
}

test('Sermon and Small Group creation recover all fields and repeat a lost response once', async ({ page, context }) => {
  const account = await testAccount()
  await loginAs(page, account)
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page.getByText('Small Groups available offline', { exact: true })).toBeVisible()
  await context.setOffline(true)
  await page.goto('/sermons/new')
  await page.getByLabel('Title').fill('A sermon from the device')
  await page.getByLabel('Pastor').fill('Pastor Cedar')
  await page.getByLabel('Campus').fill('West')
  await page.getByRole('radio', { name: 'Special' }).click()
  await page.getByRole('button', { name: 'Start taking notes' }).click()
  await page.getByRole('textbox', { name: /Sermon notes/ }).fill('Sermon notes saved on the device')
  await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page).toHaveURL(/\/sermons$/)
  await expect(page.getByText('A sermon from the device', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'New Sermon' }).click()
  await expect(page.getByLabel(/Title/)).toHaveValue('')
  await page.goto('/small-groups/new')
  await page.getByLabel('Topic').fill('Group notes from the device')
  await page.getByLabel('Attendees').fill('Maya, Rob')
  await page.getByRole('textbox', { name: 'Write something...' }).fill('Group discussion')
  await expect(page.getByRole('status').filter({ hasText: /^Draft on device$/ })).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Attendees')).toHaveValue('Maya, Rob')
  await expect(page.getByLabel('Topic')).toHaveValue('Group notes from the device')
  await expect(page.getByRole('textbox', { name: 'Write something...' })).toHaveText('Group discussion')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Queued to sync$/ })).toBeVisible()
  expect(await account.pb.collection('sermons').getFullList()).toHaveLength(0)
  expect(await account.pb.collection('small_group_notes').getFullList()).toHaveLength(0)

  let committed = 0
  const createUrl = `${pocketbaseUrl}/api/offline-notes/sermons/*`
  await context.route(createUrl, async (route) => {
    const response = await route.fetch()
    if (response.ok()) committed++
    if (committed === 1) await route.abort('connectionreset')
    else await route.fulfill({ response })
  })
  await context.setOffline(false)
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible()
  await expect.poll(() => committed, { timeout: 15_000 }).toBe(2)
  const sermons = await account.pb.collection('sermons').getFullList()
  expect(sermons).toHaveLength(1)
  expect(sermons[0]).toMatchObject({ title: 'A sermon from the device', pastor: 'Pastor Cedar', campus: 'West', service_type: 'special' })
  const groups = await account.pb.collection('small_group_notes').getFullList()
  expect(groups).toHaveLength(1)
  expect(groups[0]).toMatchObject({ topic: 'Group notes from the device', attendees: 'Maya, Rob' })
})

test('Revelations can recover a Quick Jot draft and queue two distinct entries offline', async ({ page, context }) => {
  const account = await testAccount()
  await loginAs(page, account)
  await page.setViewportSize({ width: 360, height: 780 })
  await page.getByRole('link', { name: 'New Revelation', exact: true }).click()
  await expect(page).toHaveURL(/revelations#quick-jot$/)
  const jot = page.getByRole('textbox', { name: 'Jot down a revelation' })
  await expect(jot).toBeFocused()
  await expect(jot).toBeInViewport({ ratio: 1 })
  await expect(page.getByText('Revelations available offline', { exact: true })).toBeVisible()
  await context.setOffline(true)
  await page.getByRole('textbox', { name: 'Jot down a revelation' }).fill('First revelation')
  await expect(page.getByText('Draft on device', { exact: true })).toBeVisible()
  await page.reload()
  await expect(jot).toBeFocused()
  await expect(jot).toHaveValue('First revelation')
  await page.getByRole('button', { name: 'Add' }).click()
  await expect(page.getByText('Queued to sync', { exact: true })).toBeVisible()
  await page.getByRole('textbox', { name: 'Jot down a revelation' }).fill('Second revelation')
  await page.getByRole('button', { name: 'Add' }).click()
  await expect(page.getByText('Queued to sync', { exact: true })).toHaveCount(2)
  await context.setOffline(false)
  await expect.poll(async () => (await account.pb.collection('revelations').getFullList()).map((record) => record.content).sort())
    .toEqual(['First revelation', 'Second revelation'])
})

test('a queued imported Legacy Sermon can be copied when the server deletes its original', async ({ page, context }) => {
  const account = await testAccount()
  const records = account.pb.collection('legacy_sermons')
  const original = await records.create({
    title: 'Imported notes', pastor: 'Pastor B', campus: 'South', service_type: 'unknown', source_id: 'import-2',
    date: '2026-11-27', content: '<p>Original notes</p>', user_id: account.pb.authStore.record?.id,
  })
  await loginAs(page, account)
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page.getByText('Legacy Sermons available offline', { exact: true })).toBeVisible()
  await context.setOffline(true)
  await page.goto(`/legacy-sermons/${original.id}`)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByRole('textbox', { name: 'Write something...' }).fill('Preserved imported notes')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Queued to sync', { exact: true })).toBeVisible()
  await records.delete(original.id)
  await context.setOffline(false)
  await expect(page.getByRole('heading', { name: 'Note deleted on another device' })).toBeVisible()
  // A new page downloads a fresh library without the deleted server record.
  await page.goto('/legacy-sermons')
  await expect(page.getByRole('heading', { name: 'Other local work' })).toBeVisible()
  await page.getByRole('link', { name: 'Imported notes', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Note deleted on another device' })).toBeVisible()
  await page.getByRole('button', { name: 'Save as a new note' }).click()
  const link = page.getByRole('link', { name: 'Open synced note' })
  await expect(link).toBeVisible()
  await link.click()
  await expect(page.getByText('Preserved imported notes', { exact: true })).toBeVisible()
  const copies = await records.getFullList()
  expect(copies).toHaveLength(1)
  expect(copies[0].id).not.toBe(original.id)
  expect(copies[0]).toMatchObject({ title: 'Imported notes', service_type: 'unknown', source_id: '' })
})

test('mobile sermon search filters server and queued results before library download', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await page.addInitScript(() => {
    localStorage.setItem('bible-notes-library-download', 'wifi-only')
    Object.defineProperty(navigator, 'connection', { value: Object.assign(new EventTarget(), { type: 'cellular' }) })
  })
  await page.route('**/api/offline-notes/sermons/*', route => route.abort())
  const account = await testAccount()
  const records = account.pb.collection('sermons')
  const fields = { campus: 'Hillside', pastor: "O'Neil", content: '<p>Mercy</p>',
    date: '2026-12-22', user_id: account.pb.authStore.record?.id }
  const morning = await records.create({ ...fields, title: 'Dawn', service_type: 'morning' })
  const evening = await records.create({ ...fields, title: 'Dusk', service_type: 'evening' })
  await loginAs(page, account)
  await page.goto('/sermons/new')
  await page.getByLabel('Title').fill('Local only')
  await expect(page.getByRole('status').filter({ hasText: /Saved on device/ })).toBeVisible({ timeout: 8000 })
  await page.goto('/sermons')
  const local = page.getByRole('heading', { name: 'Local only' })
  await expect(local).toBeVisible()
  const dawn = page.locator('a[href="/sermons/' + morning.id + '"]')
  const dusk = page.locator('a[href="/sermons/' + evening.id + '"]')
  const search = page.getByPlaceholder('Search sermons...').filter({ visible: true })
  for (const term of ['Dawn', "O'Neil", 'Mercy', 'Hillside']) {
    const received = page.waitForResponse(response => {
      const url = new URL(response.url())
      const filter = url.searchParams.get('filter')
      return url.pathname.endsWith('/sermons/records') && !!filter && term.split("'").every(part => filter.includes(part))
    })
    await search.fill(term)
    await search.press('Enter')
    expect((await received).ok()).toBe(true)
    await expect(dawn).toBeVisible()
    await expect(local).toHaveCount(0)
  }
  await expect(dusk).toBeVisible()
  await page.getByRole('button', { name: 'Filters', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Filters' })).toBeFocused()
  await page.getByLabel('Service type').selectOption('evening')
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(dusk).toBeVisible()
  await expect(dawn).toHaveCount(0)
  await page.getByRole('button', { name: 'Filters', exact: true }).click()
  await page.getByRole('button', { name: 'Clear', exact: true }).click()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(dawn).toBeVisible()
})

test('mobile sermon cards fit and manual sync and reset fetch remote changes', async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  const account = await testAccount()
  const records = account.pb.collection('sermons')
  const note = await records.create({ title: '?', campus: 'North'.repeat(20), pastor: 'Pastor'.repeat(16), service_type: 'morning',
    content: '<p>' + 'long'.repeat(90) + '</p>', date: '2026-12-22', user_id: account.pb.authStore.record?.id })
  await loginAs(page, account)
  const link = page.locator('a[href="/sermons/' + note.id + '"]')
  await expect(link).toBeVisible()
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
  expect(await fits()).toBe(true)
  await page.goto('/sermons')
  await expect(page.getByText('Sermons available offline', { exact: true })).toBeVisible()
  expect(await fits()).toBe(true)
  const badge = await link.getByText('Morning').boundingBox()
  const trash = await page.getByRole('button', { name: 'Delete sermon' }).boundingBox()
  expect(badge!.x + badge!.width).toBeLessThanOrEqual(trash!.x)
  await records.update(note.id, { title: 'Remote edit', service_type: 'evening' })
  await page.getByRole('button', { name: 'Sync', exact: true }).click()
  await expect(page.getByText(/Sermons synced at/)).toBeVisible()
  await expect(link).toContainText('Remote edit')
  const evening = await link.getByText('Evening').boundingBox()
  expect(evening!.x + evening!.width).toBeLessThanOrEqual(trash!.x)
  await link.click()
  await expect(page.getByRole('heading', { name: 'Remote edit' })).toBeVisible()
  expect(await fits()).toBe(true)
  await page.getByRole('button', { name: 'Edit Notes' }).click()
  const editor = page.getByRole('textbox', { name: /Sermon notes/ })
  await editor.fill('Device only')
  await context.setOffline(true)
  await expect(editor).toHaveText('Device only')
  await expect(page.getByText('Draft on device', { exact: true }).first()).toBeVisible()
  await context.setOffline(false)
  await page.goto('/settings')
  await page.evaluate(() => {
    caches.delete = async () => { throw new Error('Cache storage unavailable') }
  })
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Hard Reset & Refresh' }).click()
  await expect(page.getByText(/Reset failed/)).toBeVisible()
  await page.goto('/sermons/' + note.id)
  await expect(editor).toHaveText('Device only')
  await page.goto('/settings')
  await records.update(note.id, { title: 'Reset result' })
  page.once('dialog', dialog => dialog.accept())
  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'Hard Reset & Refresh' }).click()])
  await expect(page.getByText('Sermons available offline', { exact: true })).toBeVisible()
  await context.setOffline(true)
  await page.goto('/sermons')
  await expect(link).toContainText('Reset result')
  await link.click()
  await expect(page.getByRole('button', { name: 'Edit Notes' })).toBeVisible()
})

test('typing a burst of sermon text waits five seconds after the last key', async ({ page, context }) => {
  await signIn(page)
  await page.goto('/sermons/new')
  const title = page.getByLabel('Title')
  await expect(title).toBeVisible()
  await page.evaluate(observeCollectionWrites, 'draft-write')
  await context.setOffline(true)
  await title.pressSequentially('One short sermon title')
  await page.waitForTimeout(3000)
  await title.press('a')
  await page.waitForTimeout(3000)
  expect(await page.evaluate(() => performance.getEntriesByName('draft-write').length)).toBe(0)
  await expect(page.getByRole('status').filter({ hasText: /Saved on device/ })).toBeVisible()
})

test('a second Save after a lost create response updates one offline note without downloading again', async ({ page, context }) => {
  const pb = await signIn(page)
  await page.goto('/bible-notes')
  await expect(page.getByText('Bible Notes available offline', { exact: true })).toBeVisible()
  await page.goto('/bible-notes/new')
  const title = page.getByLabel('Title', { exact: true })
  await title.fill('First submission')
  await page.getByLabel('Verse References').fill('John 3:16')
  await page.getByLabel('Verse References').press('Enter')
  await page.getByRole('textbox', { name: 'Write your notes here...' }).fill('Online content.')
  const url = `${pocketbaseUrl}/api/collections/bible_notes/records`
  const create = `${pocketbaseUrl}/api/bible-notes/*/offline-create`
  let downloads = 0
  page.on('request', request => {
    if (request.url().startsWith(url) && new URL(request.url()).searchParams.has('skipTotal')) downloads++
  })
  let committed = false
  await page.route(create, async route => {
    if (!committed) {
      expect((await route.fetch()).ok()).toBe(true)
      committed = true
    }
    await route.abort('connectionreset')
  })
  const save = page.getByRole('button', { name: 'Save Note', exact: true })
  await save.click()
  await expect.poll(() => committed).toBe(true)
  await context.setOffline(true)
  await title.fill('Second submission')
  await expect(save).toBeEnabled()
  await save.click()
  await expect(save).toBeDisabled()
  await page.unroute(create)
  await context.setOffline(false)
  await expect.poll(async () => (await pb.collection('bible_notes').getFullList()).map(note => note.title))
    .toEqual(['Second submission'])
  await expect(page.getByText('Synced', { exact: true })).toBeVisible()
  expect(downloads).toBeLessThanOrEqual(1) // reconnect only
  await context.setOffline(true)
  await page.goto('/bible-notes')
  await expect(page.getByText('Second submission', { exact: true })).toBeVisible()
})

test('cached library and note open when document requests stall on a connected device', async ({ page, context }) => {
  const pb = await signIn(page, client => client.collection('bible_notes').create({
    title: 'Slow connection', date: '2026-10-01', verse_refs: ['Genesis 12:2'],
    content: '<p>Offline text.</p>', user_id: client.authStore.record?.id,
  }))
  const [note] = await pb.collection('bible_notes').getFullList()
  await page.getByRole('link', { name: 'Bible Notes', exact: true }).click()
  await expect(page.getByText('Bible Notes available offline', { exact: true })).toBeVisible()
  let stalled = 0
  await context.route(/\/bible-notes(\/[a-z0-9]{15})?$/, async route => {
    if (route.request().headers().accept?.includes('text/html')) {
      stalled++
      return // Leave the network request unanswered until the context closes.
    }
    await route.continue()
  })
  await page.goto('/bible-notes', { timeout: 5000 })
  await expect(page.getByText('Bible Notes available offline', { exact: true })).toBeVisible()
  await page.goto(`/bible-notes/${note.id}`, { timeout: 5000 })
  await expect(page.getByRole('heading', { name: 'Slow connection' })).toBeVisible()
  expect(stalled).toBeGreaterThanOrEqual(2)
})

test('a slow first navigation still uses the network when the cached page is missing', async ({ page, context }) => {
  await signIn(page)
  await page.getByRole('link', { name: 'Bible Notes', exact: true }).click()
  await expect(page.getByText('Bible Notes available offline', { exact: true })).toBeVisible()
  expect(await page.evaluate(async () => {
    const cache = await caches.open('bible-note-shell')
    return cache.delete('/bible-notes/new', { ignoreVary: true })
  })).toBe(true)
  let delayed = false
  await context.route('**/bible-notes/new', async route => {
    if (route.request().headers().accept?.includes('text/html')) {
      delayed = true
      // Deliver the response after the two-second cache fallback.
      await new Promise(resolve => setTimeout(resolve, 2300))
    }
    await route.continue()
  })
  await page.goto('/bible-notes/new', { timeout: 6000 })
  await expect(page.getByLabel('Title', { exact: true })).toBeVisible()
  expect(delayed).toBe(true)
})

test('a lost edit response preserves the next queued save separately from the local draft', async ({ page, context }) => {
  const pb = await signIn(page, client => client.collection('bible_notes').create({
    title: 'Original', date: '2026-10-01', verse_refs: ['Genesis 12:2'],
    content: '<p>Original text.</p>', user_id: client.authStore.record?.id,
  }))
  const records = pb.collection('bible_notes')
  const [note] = await records.getFullList()
  await page.goto(`/bible-notes/${note.id}`)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const title = page.getByLabel('Title', { exact: true })
  const save = page.getByRole('button', { name: 'Save Changes', exact: true })
  const url = `${pocketbaseUrl}/api/bible-notes/${note.id}/offline-save`
  await page.route(url, async route => {
    expect((await route.fetch()).ok()).toBe(true)
    await route.abort('connectionreset')
  })
  await title.fill('First edit')
  await save.click()
  await expect.poll(async () => (await records.getOne(note.id)).title).toBe('First edit')
  await context.setOffline(true)
  await title.fill('Second edit')
  await save.click()
  await expect(save).toBeDisabled()
  await title.fill('Private draft')
  await expect(page.getByText('Local draft', { exact: true })).toBeVisible()
  await page.unroute(url)
  await context.setOffline(false)
  await expect(page.getByText('Synced', { exact: true })).toBeVisible()
  expect((await records.getOne(note.id)).title).toBe('Second edit')
  await page.reload()
  await expect(title).toHaveValue('Private draft')
})

for (const first of ['detail', 'save']) {
  test(`stalled group opens queued work before ${first} responds`, async ({ page, context }) => {
    const pb = await signIn(page)
    await page.getByRole('link', { name: 'Settings', exact: true }).click()
    await expect(page.getByText('Small Groups available offline', { exact: true })).toBeVisible({ timeout: 15_000 })
    await context.setOffline(true)
    await page.goto('/small-groups/new')
    await page.getByLabel('Topic').fill('Submitted group')
    await page.getByLabel('Attendees').fill('Anna')
    await page.getByRole('textbox', { name: 'Write something...' }).fill('Discussion')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Queued to sync', { exact: true })).toBeVisible()
    const url = page.url()
    await page.close()
    const reopened = await context.newPage()
    let save: Route | undefined
    let detail: Route | undefined
    await reopened.route('**/api/offline-notes/small_group_notes/*', route => { save = route })
    await reopened.route('**/api/collections/small_group_notes/records/*', route => { detail = route })
    await context.setOffline(false)
    await reopened.goto(url)
    await expect.poll(() => !!save && !!detail).toBe(true)
    const topic = reopened.getByLabel('Topic', { exact: true })
    await expect(topic).toHaveValue('Submitted group', { timeout: 2000 })
    await reopened.evaluate(observeCollectionWrites, 'pending-draft')
    await topic.selectText()
    await topic.pressSequentially('Private changes')
    // While an acknowledgement could remount the editor, each change is durable.
    await expect.poll(() => reopened.evaluate(() => performance.getEntriesByName('pending-draft').length))
      .toBe('Private changes'.length)
    await expect(reopened.getByText('Newer draft on this device')).toBeVisible()
    const response = await save!.fetch()
    expect(response.ok()).toBe(true)
    const releaseDetail = async () => {
      const received = reopened.waitForResponse(detail!.request().url())
      await detail!.continue()
      expect((await received).ok()).toBe(true)
    }
    if (first === 'detail') await releaseDetail()
    await save!.fulfill({ response })
    await expect(reopened.getByText('Draft on device', { exact: true })).toBeVisible()
    if (first === 'save') await releaseDetail()
    await expect(topic).toHaveValue('Private changes')
    await context.setOffline(true)
    await reopened.reload()
    await expect(topic).toHaveValue('Private changes')
    expect((await pb.collection('small_group_notes').getFullList()).map(note => note.topic)).toEqual(['Submitted group'])
  })
}

for (const [path, collection] of [['small-groups', 'small_group_notes'], ['bible-notes', 'bible_notes']]) {
  test(`stalled ${path} request without a local copy offers retry`, async ({ page }) => {
    await signIn(page)
    const id = 'aaaaaaaaaaaaaaa'
    await page.route(`**/api/collections/${collection}/records/${id}`, () => {})
    await page.goto(`/${path}/${id}`)
    await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible({ timeout: 13000 })
  })
}

for (const choice of ['Keep local version', 'Keep server version']) {
  test(`changed create after lost response supports ${choice}`, async ({ page, context }) => {
    const pb = await signIn(page)
    const records = pb.collection('bible_notes')
    await page.goto('/bible-notes/new')
    const title = page.getByLabel('Title', { exact: true })
    await title.fill('Initial create')
    await page.getByLabel('Verse References').fill('John 3:16')
    await page.getByLabel('Verse References').press('Enter')
    await page.getByRole('textbox', { name: 'Write your notes here...' }).fill('My reflection')
    const url = `${pocketbaseUrl}/api/bible-notes/*/offline-create`
    let committed = false
    await page.route(url, async route => {
      if (!committed) {
        expect((await route.fetch()).ok()).toBe(true)
        committed = true
      }
      await route.abort('connectionreset')
    })
    const save = page.getByRole('button', { name: 'Save Note', exact: true })
    await save.click()
    await expect.poll(() => committed).toBe(true)
    await context.setOffline(true)
    await title.fill('Later submission')
    await save.click()
    await expect(save).toBeDisabled()
    await title.fill('Unsubmitted text')
    await expect(page.getByText('Local draft', { exact: true })).toBeVisible()
    const [original] = await records.getFullList()
    await records.update(original.id, { title: 'Remote edit' })
    await page.unroute(url)
    await context.setOffline(false)
    const conflict = page.getByRole('region', { name: 'Resolve sync conflict' })
    await expect(conflict).toBeVisible()
    await page.reload()
    await expect(conflict.getByText('Later submission')).toBeVisible()
    await expect(conflict.getByText('Remote edit')).toBeVisible()
    await page.getByText('Note editor', { exact: true }).click()
    await title.fill('Typed during conflict review')
    if (choice === 'Keep local version') {
      await records.update(original.id, { title: 'Changed again' })
      await conflict.getByRole('button', { name: choice }).click()
      await expect(conflict.getByText('Changed again')).toBeVisible()
    }
    await conflict.getByRole('button', { name: choice }).click()
    await expect(conflict).toHaveCount(0)
    await expect.poll(async () => (await records.getFullList()).map(({ id, title }) => [id, title]))
      .toEqual([[original.id, choice === 'Keep local version' ? 'Later submission' : 'Remote edit']])
    await page.goto(`/bible-notes/${original.id}`)
    await expect(title).toHaveValue('Typed during conflict review')
  })
}

for (const { destination, competing, hasDraft, stale } of [
  { destination: 'local draft', competing: false, hasDraft: true },
  { destination: 'queued save and local draft', competing: true, hasDraft: true },
  { destination: 'queued save', competing: true, hasDraft: false },
  { destination: 'local draft and two competing queued saves', competing: true, hasDraft: true, stale: true },
]) {
  test(`replacement retains the second queued save alongside a destination ${destination}`, async ({ page, context }) => {
    const pb = await signIn(page, client => client.collection('bible_notes').create({
      title: 'Original', date: '2026-10-01', verse_refs: ['John 3:16'],
      content: '<p>Reflection</p>', user_id: client.authStore.record?.id,
    }))
    const records = pb.collection('bible_notes')
    const [original] = await records.getFullList()
    await page.goto(`/bible-notes/${original.id}`)
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await records.delete(original.id)
    const title = page.getByLabel('Title', { exact: true })
    await title.fill('Replacement A')
    await page.getByRole('button', { name: 'Save Changes' }).click()
    const createUrl = `${pocketbaseUrl}/api/bible-notes/*/offline-create`
    let release: (() => Promise<void>) | undefined
    await page.route(createUrl, async route => {
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      release = () => route.fulfill({ response })
    })
    await page.getByRole('region', { name: 'Bible Note deleted on another device' })
      .getByRole('button', { name: 'Save as a new note' }).click()
    await expect.poll(() => !!release).toBe(true)
    await title.fill('Second submission B')
    const save = page.getByRole('button', { name: 'Save as a new note' })
    await save.click()
    await expect(save).toBeDisabled()
    const [replacement] = await records.getFullList()
    const url = `/bible-notes/${replacement.id}`
    const openDestination = async () => {
      const tab = await context.newPage()
      // Other tabs must not reconcile the first tab's outstanding request.
      await tab.route(createUrl, route => route.abort('connectionreset'))
      await tab.route('**/api/bible-notes/*/offline-save', route => route.abort('connectionreset'))
      await tab.goto(url)
      await tab.getByRole('button', { name: 'Edit', exact: true }).click()
      return tab
    }
    const staleTab = stale ? await openDestination() : undefined
    const second = await openDestination()
    const otherTitle = second.getByLabel('Title', { exact: true })
    if (competing) {
      await otherTitle.fill('Destination submission')
      await second.getByRole('button', { name: 'Save Changes' }).click()
      await expect(second.getByText('Waiting to sync', { exact: true })).toBeVisible()
    }
    if (hasDraft) {
      await otherTitle.fill('Destination draft C')
      await expect(second.getByText('Local draft', { exact: true })).toBeVisible()
    }
    await second.close()
    await release!()
    await expect(page.getByRole('link', { name: 'Open saved note' })).toBeVisible()
    if (staleTab) {
      // The acknowledgement presents the destination conflict in this tab and
      // collapses the editor. Reopen it as a user would before typing.
      await expect(staleTab.getByRole('button', { name: 'Keep incoming queued save' })).toBeVisible()
      await staleTab.getByText('Note editor', { exact: true }).click()
      const staleTitle = staleTab.getByLabel('Title', { exact: true })
      await expect(staleTitle).toBeVisible()
      await staleTitle.fill('Third submission')
      // The conflict button is already visible. Wait for the third submission's
      // transaction to commit before closing the tab that owns the write.
      await staleTab.evaluate(() => {
        const put = IDBObjectStore.prototype.put
        IDBObjectStore.prototype.put = function (value, key) {
          if (this.name === 'bible-note-edits' && Object.values(value).some(edit =>
            (edit as { competingSave?: { additional?: { values: { title: string } }[] } })
              .competingSave?.additional?.some(job => job.values.title === 'Third submission'))) {
            this.transaction.addEventListener('complete', () => performance.mark('third-committed'))
          }
          return put.call(this, value, key)
        }
      })
      await staleTab.getByRole('button', { name: 'Save Changes' }).click()
      await expect.poll(() => staleTab.evaluate(() => performance.getEntriesByName('third-committed').length)).toBeGreaterThan(0)
      await expect(staleTab.getByRole('button', { name: 'Keep incoming queued save' })).toBeVisible()
      await staleTab.close()
    }
    await page.goto(url)
    if (competing) {
      await expect(page.getByText('Destination submission', { exact: true })).toBeVisible()
      await expect(page.getByText('Second submission B', { exact: true })).toBeVisible()
      expect((await records.getOne(replacement.id)).title).toBe('Replacement A')
      await page.getByRole('button', { name: 'Keep incoming queued save' }).click()
    }
    if (stale) {
      await expect(page.getByText('Third submission', { exact: true })).toBeVisible()
      await expect(page.getByText('Second submission B', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Keep existing queued save' }).click()
    }
    await expect.poll(async () => (await records.getFullList()).map(note => note.title)).toEqual(['Second submission B'])
    if (hasDraft) {
      await page.reload()
      await expect(title).toHaveValue('Destination draft C')
    } else {
      await expect(title).toHaveValue('Second submission B')
    }
  })
}

test('late refresh preserves confirmations and an existing queued, next and draft record', async ({ page, context }) => {
  const pb = await signIn(page)
  await page.goto('/settings')
  for (const area of offlineAreas) await expect(page.getByText(`${area.label} available offline`, { exact: true })).toBeVisible()
  const id = randomUUID().replaceAll('-', '').slice(0, 15)
  const account = JSON.stringify([pb.baseURL, pb.authStore.record?.id])
  await context.setOffline(true)
  // Seed the persisted format from existing installations, before starting the new client.
  await page.evaluate(({ account, id, areas }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('bible-notes-offline')
    open.onsuccess = () => {
      const tx = open.result.transaction('offline-collections', 'readwrite')
      const store = tx.objectStore('offline-collections')
      for (const { collection, values } of areas) {
        const deleted = collection === 'legacy_sermons'
        const key = deleted ? 'deleted12345678' : id
        const submitted = { ...values, content: '<p>Confirmed reflection</p>', date: '2026-11-27' }
        const queued = { id, revision: crypto.randomUUID(), values: submitted, base: null, attempted: true }
        const later = collection === 'small_group_notes' ? {
          next: { ...queued, attempted: false, revision: crypto.randomUUID(), values: { ...submitted, topic: 'Second submission' } },
          draft: { base: null, values: { ...submitted, topic: 'Later draft' } },
        } : {}
        store.put({ library: [], records: {}, work: { [key]: { deleted, queued, ...later } } }, JSON.stringify([account, collection]))
      }
      tx.oncomplete = () => { open.result.close(); resolve() }
      tx.onabort = () => reject(tx.error)
    }
  }), { account, id, areas: offlineAreas })

  const downloads: Array<() => Promise<void>> = []
  await page.route('**/api/collections/*/records?*', async route => {
    const url = new URL(route.request().url())
    if (!url.searchParams.has('skipTotal') || !offlineAreas.some(area => url.pathname.includes('/' + area.collection + '/'))) {
      return route.continue()
    }
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    downloads.push(() => route.fulfill({ response }))
  })
  let resume!: () => void
  const ready = new Promise<void>(resolve => { resume = resolve })
  let sermonAttempts = 0
  await page.route('**/api/offline-notes/*/*', async route => {
    await ready
    if (route.request().url().includes('/sermons/') && ++sermonAttempts === 1) {
      expect((await route.fetch()).ok()).toBe(true)
      return route.abort('connectionreset')
    }
    await route.continue()
  })
  await page.addInitScript(observeCollectionWrites, 'collection-write')
  await page.goto('about:blank')
  await context.setOffline(false)
  await page.goto('/settings')
  await expect.poll(() => downloads.length).toBe(4)
  resume()
  const writes = () => page.evaluate(() => performance.getEntriesByName('collection-write').length)
  // Four persistent download generations plus four confirmations, one
  // follow-up attempt and one conflict update. The lost reply adds no write.
  await expect.poll(writes, { timeout: 8000 }).toBe(10)
  expect(sermonAttempts).toBe(2)
  await Promise.all(downloads.map(send => send()))
  await expect.poll(writes).toBe(14)
  const groupRecords = pb.collection('small_group_notes')
  expect((await groupRecords.getOne(id)).topic).not.toBe('Second submission')
  // Old queued revisions do not identify the editor session. Both versions
  // must be reviewable rather than assuming the later Save may overwrite.
  await page.goto(`/small-groups/${id}`)
  await expect(page.getByRole('heading', { name: 'Resolve sync conflict' })).toBeVisible()
  await expect(page.getByText('Second submission', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Keep local version' }).click()
  await expect.poll(async () => (await groupRecords.getOne(id)).topic).toBe('Second submission')
  await context.setOffline(true)
  for (const area of offlineAreas) {
    const records = await pb.collection(area.collection).getFullList()
    expect(records.map(record => record.id)).toEqual([id])
    await page.goto(area.path)
    const link = page.locator(`a[href="${area.path}/${id}"]`)
    await expect(link).toHaveCount(1)
    const search = page.locator('input[placeholder*="earch"]:visible').last()
    await search.fill('no such reflection')
    if (area.collection === 'small_group_notes') await expect(page.getByText('Later draft', { exact: true })).toBeVisible()
    else await expect(link).toHaveCount(0)
    await search.fill('Confirmed reflection')
    await expect(page.getByText('Other local work', { exact: true })).toHaveCount(0)
    await expect(link).toHaveCount(1)
    await link.click()
    if (area.collection === 'small_group_notes') {
      expect(records[0].topic).toBe('Second submission')
      await expect(page.getByLabel('Topic', { exact: true })).toHaveValue('Later draft')
    } else {
      await expect(page.getByText('Confirmed reflection', { exact: true })).toBeVisible()
    }
  }
})

test('only a complete refresh removes an unchanged deleted record', async ({ page, context }) => {
  const pb = await signIn(page, client => client.collection('small_group_notes').create({
    user_id: client.authStore.record?.id, topic: 'Removed topic', attendees: 'Anna',
    content: '<p>Discussion</p>', date: '2026-11-27',
  }))
  await page.goto('/small-groups')
  await expect(page.getByText('Small Groups available offline', { exact: true })).toBeVisible()
  const records = pb.collection('small_group_notes')
  const [original] = await records.getFullList()
  await records.delete(original.id)
  const pattern = '**/api/collections/small_group_notes/records?*'
  let interrupted = false
  await page.route(pattern, async route => {
    const url = new URL(route.request().url())
    if (!url.searchParams.has('skipTotal')) return route.continue()
    if (url.searchParams.get('page') === '1') {
      return route.fulfill({ json: { page: 1, perPage: 1, items: [{ ...original, id: 'other1234567890' }] } })
    }
    interrupted = true
    await route.abort('connectionreset')
  })
  await page.reload()
  await expect.poll(() => interrupted).toBe(true)
  await context.setOffline(true)
  await page.reload()
  const link = page.locator(`a[href="/small-groups/${original.id}"]`)
  await expect(link).toHaveCount(1)
  await page.unroute(pattern)
  await page.evaluate(observeCollectionWrites, 'deletion-refreshed')
  await context.setOffline(false)
  await expect.poll(() => page.evaluate(() => performance.getEntriesByName('deletion-refreshed').length)).toBeGreaterThan(0)
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByText('Small Groups available offline', { exact: true })).toBeVisible()
  await expect(link).toHaveCount(0)
})

test('a queued save confirmed during the first offline library download survives a stale response', async ({ page, context }) => {
  let release: (() => Promise<void>) | undefined
  await page.route('**/api/collections/bible_notes/records?**', async route => {
    if (!new URL(route.request().url()).searchParams.has('skipTotal')) return route.continue()
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    release = () => route.fulfill({ response })
  })
  await signIn(page)
  await expect.poll(() => !!release).toBe(true)
  await page.getByRole('link', { name: 'New Note', exact: true }).click()
  await page.getByLabel('Title', { exact: true }).fill('First download confirmation')
  await page.getByLabel('Verse References').fill('John 3:16')
  await page.getByLabel('Verse References').press('Enter')
  await page.getByRole('textbox', { name: 'Write your notes here...' }).fill('Saved before the download finished.')
  await page.getByRole('button', { name: 'Save Note', exact: true }).click()
  await expect(page.getByText('Synced', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  const ready = page.getByText('Bible Notes available offline', { exact: true })
  await expect(ready).toHaveCount(0)
  await release!()
  await expect(ready).toBeVisible()
  await context.setOffline(true)
  await page.goto('/bible-notes')
  await expect(page.getByText('First download confirmation', { exact: true })).toBeVisible()
})


test('independent blank Bible forms retain both offline submissions across a reload', async ({ page, context }) => {
  const pb = await signIn(page)
  await page.goto('/bible-notes')
  await expect(page.getByText('Bible Notes available offline', { exact: true })).toBeVisible()
  await context.setOffline(true)
  const second = await context.newPage()
  await Promise.all([page.goto('/bible-notes/new#new'), second.goto('/bible-notes/new#new')])
  for (const [editor, title] of [[page, 'First independent note'], [second, 'Second independent note']] as const) {
    await expect(editor.getByLabel('Title', { exact: true })).toHaveValue('')
    await editor.getByLabel('Title', { exact: true }).fill(title)
    await editor.getByLabel('Verse References').fill('Genesis 12:2')
    await editor.getByLabel('Verse References').press('Enter')
    await editor.getByRole('textbox', { name: 'Write your notes here...' }).fill('Separate synthetic content.')
    await editor.getByRole('button', { name: 'Save Note', exact: true }).click()
    await expect(editor.getByText('Waiting to sync', { exact: true })).toBeVisible()
  }
  await second.close()
  await page.goto('/bible-notes')
  await expect(page.getByRole('link', { name: 'First independent note' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Second independent note' })).toBeVisible()
  await context.setOffline(false)
  await expect.poll(async () => (await pb.collection('bible_notes').getFullList()).map((record) => record.title).sort()).toEqual([
    'First independent note', 'Second independent note',
  ])
})

test('a quick editor close persists the last typing before leaving', async ({ page }) => {
  const pb = await signIn(page, (client) => client.collection('bible_notes').create({
    title: 'Before the quick close',
    date: '2026-10-01',
    verse_refs: ['Genesis 12:2'],
    content: '<p>Before editing the title.</p>',
    user_id: client.authStore.record?.id,
  }))
  const [note] = await pb.collection('bible_notes').getFullList()
  await page.goto(`/bible-notes/${note.id}`)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  // Synchronously fire the input and close in the same task, before the draft timer can run.
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('#title')
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent === 'Close editor')
    if (!input || !button) throw new Error('Editor controls are missing')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Safe after quick close')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    button.click()
  })
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Safe after quick close')
  expect((await pb.collection('bible_notes').getOne(note.id)).title).toBe('Before the quick close')
})


test('two editors reopening the same creation draft keep separate typing', async ({ page, context }) => {
  const pb = await signIn(page)
  await page.goto('/bible-notes')
  await expect(page.getByText('Bible Notes available offline', { exact: true })).toBeVisible()
  await context.setOffline(true)
  await page.goto('/bible-notes/new#new')
  await page.getByLabel('Title', { exact: true }).fill('Shared original draft')
  await page.getByRole('button', { name: 'Back to notes' }).click()
  const recover = page.getByRole('link', { name: 'Shared original draft' })
  const path = await recover.getAttribute('href')
  expect(path).toContain('#draft=')
  const second = await context.newPage()
  await Promise.all([page.goto(path!), second.goto(path!)])
  const titleA = page.getByLabel('Title', { exact: true })
  const titleB = second.getByLabel('Title', { exact: true })
  await expect(titleA).toHaveValue('Shared original draft')
  await expect(titleB).toHaveValue('Shared original draft')
  await titleA.fill('First editor recovery')
  await page.getByRole('button', { name: 'Back to notes' }).click()
  await expect(page.getByRole('link', { name: 'First editor recovery' })).toBeVisible()
  await titleB.fill('Second editor recovery')
  await expect(second.getByText(/Your text is in a separate draft/)).toBeVisible()
  await second.getByRole('button', { name: 'Back to notes' }).click()
  await expect(second.getByRole('link', { name: 'First editor recovery' })).toBeVisible()
  await expect(second.getByRole('link', { name: 'Second editor recovery' })).toBeVisible()
  expect(await pb.collection('bible_notes').getFullList()).toHaveLength(0)
})

test('stalled Bible Notes download times out and retries without native AbortSignal.timeout', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(AbortSignal, 'timeout', { value: undefined })
    localStorage.setItem('bible-notes-library-download', 'wifi-only')
    Object.defineProperty(navigator, 'connection', { value: Object.assign(new EventTarget(), { type: 'unknown' }) })
  })
  await signIn(page)
  await page.goto('/settings')
  const download = page.getByRole('button', { name: 'Download now', exact: true })
  const fullList = (url: URL) => url.pathname.endsWith('/bible_notes/records') && url.searchParams.has('skipTotal')
  await page.route(fullList, () => {}, { times: 1 })
  await download.click()
  await expect(page.getByText('Couldn’t prepare Bible Notes for offline use')).toBeVisible({ timeout: 16_000 })
  await download.click()
  await expect(page.getByText('Bible Notes available offline', { exact: true })).toBeVisible()
})

test('mobile Bible Notes keep formatting visible and sync without entering details', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/bglinks.js', route => route.fulfill({
    contentType: 'application/javascript',
    body: `window.BGLinks = { linkVerses() {
      if (document.querySelector('[data-note-editor]')) throw new Error('Scanning an active editor')
      document.body.dataset.versesScanned = 'true'
    } }`,
  }))
  const account = await testAccount()
  await loginAs(page, account)
  await page.goto('/small-groups')
  await expect(page.locator('body')).toHaveAttribute('data-verses-scanned', 'true')
  const search = page.getByRole('search').getByRole('textbox')
  await expect(search).toBeVisible()
  expect((await search.boundingBox())!.width).toBeGreaterThan(240)
  await search.fill('A thought')
  await page.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(search).not.toBeFocused()
  await page.goto('/bible-notes/new')
  const details = page.getByRole('button', { name: /Note details/ })
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await details.click()
  await page.getByLabel('Date', { exact: true }).fill('')
  await details.click()
  const editor = page.getByRole('textbox', { name: 'Write your notes here...' })
  await editor.fill('John 3:16 ' + 'A thought about love. '.repeat(100))
  expect((await editor.boundingBox())!.width).toBeGreaterThan(330)
  await editor.press('Control+End')
  await expect(page.getByRole('group', { name: 'Text formatting' })).toBeInViewport({ ratio: 1 })
  await page.getByRole('button', { name: 'Save Note', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Synced$/ })).toBeVisible()
  const [saved] = await account.pb.collection('bible_notes').getFullList()
  expect(saved.title).toMatch(/^John 3:16/)
  expect(saved.date).toBeTruthy()
  expect(saved.verse_refs).toEqual([])
  expect(errors).toEqual([])
})
