import { randomUUID } from 'node:crypto'
import { expect, test, type Page, type Route } from '@playwright/test'
import PocketBase, { getTokenPayload } from 'pocketbase'

const pocketbaseUrl = process.env.NEXT_PUBLIC_POCKETBASE_URL || 'http://127.0.0.1:8180'
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(pocketbaseUrl).hostname)) {
  throw new Error('Run this workflow against a local test PocketBase database.')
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

  const createUrl = `${pocketbaseUrl}/api/collections/bible_notes/records`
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
  await expect(waiting.getByRole('button', { name: 'Save Note', exact: true })).toBeDisabled()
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
      await context.route(`${pocketbaseUrl}/api/collections/bible_notes/records`, async (route) => {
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
    response.url() === `${pocketbaseUrl}/api/collections/bible_notes/records` &&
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
    } else {
      if (area.field) await page.getByLabel(area.field, { exact: true }).fill('Local note heading')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
    }
    await expect(page.getByRole('status').filter({ hasText: /^Queued to sync$/ })).toBeVisible()
    await content.fill('Draft after explicit save')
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
  await expect(page.getByRole('status').filter({ hasText: /^Draft on device$/ })).toBeVisible()
  await page.reload()
  await expect(page.getByLabel('Title')).toHaveValue('A sermon from the device')
  await expect(page.getByLabel('Pastor')).toHaveValue('Pastor Cedar')
  await expect(page.getByLabel('Campus')).toHaveValue('West')
  await page.getByRole('button', { name: 'Start taking notes' }).click()
  await expect(page.getByRole('textbox', { name: /Sermon notes/ })).toHaveText('Sermon notes saved on the device')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Queued to sync$/ })).toBeVisible()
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
  await expect.poll(() => committed).toBe(2)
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
  await page.getByRole('link', { name: 'Revelations', exact: true }).click()
  await expect(page.getByText('Revelations available offline', { exact: true })).toBeVisible()
  await context.setOffline(true)
  await page.getByRole('textbox', { name: 'Jot down a revelation' }).fill('First revelation')
  await expect(page.getByText('Draft on device', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Jot down a revelation' })).toHaveValue('First revelation')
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
