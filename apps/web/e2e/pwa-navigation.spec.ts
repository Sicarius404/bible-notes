import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import PocketBase from 'pocketbase'

const pocketbaseUrl = process.env.NEXT_PUBLIC_POCKETBASE_URL || 'http://127.0.0.1:8180'
if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(pocketbaseUrl).hostname)) {
  throw new Error('Run this workflow against a local test PocketBase database.')
}

test('Home is the installed app entry point and a real note link recovers from a stalled origin', async ({ page, context }) => {
  const pb = new PocketBase(pocketbaseUrl)
  const email = `pwa-navigation-${randomUUID()}@example.com`
  const password = randomUUID()
  await pb.collection('users').create({ email, password, passwordConfirm: password, name: 'Navigation fixture' })
  await pb.collection('users').authWithPassword(email, password)
  const note = await pb.collection('bible_notes').create({
    title: 'A note on a slow connection', date: '2026-10-01', verse_refs: ['Genesis 12:2'],
    content: '<p>Offline navigation fixture.</p>', user_id: pb.authStore.record?.id,
  })
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign In', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  const manifestPath = await page.locator('link[rel="manifest"]').getAttribute('href')
  expect(manifestPath).toBeTruthy()
  const manifest = await page.request.get(manifestPath!)
  expect(manifest.ok()).toBe(true)
  expect((await manifest.json()).start_url).toBe('/')

  await page.getByRole('link', { name: 'Bible Notes', exact: true }).click()
  await expect(page.getByText('Bible Notes available offline', { exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await page.getByRole('button', { name: 'Expand note A note on a slow connection' }).click()
  expect(await page.evaluate(() => navigator.onLine)).toBe(true)

  let stalledClient = 0
  let stalledDocument = 0
  await context.route(url => url.pathname === `/bible-notes/${note.id}`, async route => {
    if (route.request().headers().accept?.includes('text/html')) {
      stalledDocument++
    } else {
      stalledClient++
    }
    // Both requests to the origin stall; the document fallback serves the warmed shell.
  })
  await page.getByRole('link', { name: 'View Full Note' }).click({ timeout: 8000 })
  await expect(page.getByRole('heading', { name: 'A note on a slow connection' })).toBeVisible({ timeout: 8000 })
  expect(stalledClient).toBeGreaterThanOrEqual(1)
  expect(stalledDocument).toBeGreaterThanOrEqual(1)
})
