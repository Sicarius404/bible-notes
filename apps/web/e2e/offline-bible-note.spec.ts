import { randomUUID } from 'node:crypto'
import { expect, test, type Page, type Route } from '@playwright/test'
import PocketBase from 'pocketbase'

const pocketbaseUrl = process.env.NEXT_PUBLIC_POCKETBASE_URL || 'http://127.0.0.1:8180'
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(pocketbaseUrl).hostname)) {
  throw new Error('Run this workflow against a local test PocketBase database.')
}

async function signIn(page: Page) {
  const pb = new PocketBase(pocketbaseUrl)
  const email = `bib8-${randomUUID()}@example.com`
  const password = randomUUID()
  await pb.collection('users').create({ email, password, passwordConfirm: password, name: 'Offline workflow' })
  await pb.collection('users').authWithPassword(email, password)

  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign In', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  return pb
}

test('recovers an offline Bible Note and syncs it once after a lost response', async ({ context, page }) => {
  const pb = await signIn(page)
  await page.waitForFunction(async () =>
    navigator.serviceWorker.controller &&
    (await Promise.all(['/', '/bible-notes', '/bible-notes/new'].map((path) => caches.match(path)))).every(Boolean),
  )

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
