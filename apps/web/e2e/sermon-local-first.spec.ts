import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import PocketBase from 'pocketbase'

const url = new URL(process.env.NEXT_PUBLIC_POCKETBASE_URL || 'http://127.0.0.1:8180')
if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
  throw new Error('These tests only run against a local test PocketBase database.')
}

test('an untitled sermon survives offline autosave, reopening Home, and title edit', async ({ page, context }) => {
  const pb = new PocketBase(url.origin)
  const email = `local-sermon-${randomUUID()}@example.com`
  const password = randomUUID()
  await pb.collection('users').create({ email, password, passwordConfirm: password, name: 'Local sermon workflow' })
  await pb.collection('users').authWithPassword(email, password)
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign In', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page.getByText('Sermons available offline', { exact: true })).toBeVisible()
  await page.goto('/sermons/new')
  await page.getByRole('button', { name: 'Start taking notes' }).click()
  await context.setOffline(true)
  await page.getByRole('textbox', { name: /Sermon notes/ }).fill('Capture this thought from church')
  await expect(page.getByRole('status').filter({ hasText: /^Saved on device · Waiting to sync$/ })).toBeVisible({ timeout: 12_000 })
  await page.close()
  const reopened = await context.newPage()
  await reopened.goto('/')
  await expect(reopened.getByRole('heading', { name: 'Welcome back' })).toBeVisible()
  const localNote = reopened.locator('a[href^="/sermons/"]').filter({ hasText: '?' })
  await expect(localNote).toHaveCount(1)
  const href = await localNote.getAttribute('href')
  await localNote.click()
  await expect(reopened.getByRole('textbox', { name: /Sermon notes/ })).toHaveText('Capture this thought from church')
  await reopened.getByRole('button', { name: 'Details' }).click()
  await reopened.getByLabel(/Title/).fill('After church')
  await reopened.getByRole('button', { name: 'Back to notes' }).click()
  await reopened.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(reopened).toHaveURL(/\/sermons$/)
  await expect(reopened.locator(`a[href="${href}"]`)).toContainText('After church')
  expect(await pb.collection('sermons').getFullList()).toHaveLength(0)
  await context.setOffline(false)
  await reopened.getByRole('button', { name: 'Sync', exact: true }).click()
  await expect.poll(async () => (await pb.collection('sermons').getFullList()).map(({ id, title }) => ({ id, title })))
    .toEqual([{ id: href?.split('/').pop(), title: 'After church' }])
  expect((await pb.collection('sermons').getFullList())[0].content).toContain('Capture this thought from church')
  await reopened.getByRole('link', { name: 'New Sermon' }).click()
  await expect(reopened.getByLabel(/Title/)).toHaveValue('')
})

test('v5 preserves existing v4 sermon drafts and prevents old bundles writing again', async ({ page }) => {
  const pb = new PocketBase(url.origin)
  const email = `upgrade-sermon-${randomUUID()}@example.com`
  const password = randomUUID()
  const user = await pb.collection('users').create({
    email, password, passwordConfirm: password, name: 'Offline version upgrade',
  })
  await pb.collection('users').authWithPassword(email, password)
  await page.goto('/login')
  await page.evaluate(({ origin, id }) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('bible-notes-offline', 4)
    request.onupgradeneeded = () => {
      for (const name of ['bible-note-creation', 'bible-note-library', 'bible-note-edits', 'offline-collections']) {
        request.result.createObjectStore(name)
      }
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => db.close()
      const tx = db.transaction('offline-collections', 'readwrite')
      tx.objectStore('offline-collections').put({
        library: null, records: {}, work: {
          new: { draft: { base: null, values: {
            title: 'Draft from v4', date: '2026-12-21', content: '<p>Unfinished sermon from the old app</p>',
            pastor: '', campus: '', service_type: 'morning',
          } } },
        },
      }, JSON.stringify([JSON.stringify([origin, id]), 'sermons']))
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    }
    request.onerror = () => reject(request.error)
  }), { origin: url.origin, id: user.id })
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign In', exact: true }).click()
  await expect(page.getByRole('link', { name: /Draft from v4/ })).toBeVisible()
  expect(await page.evaluate(() => new Promise<string>((resolve) => {
    const request = indexedDB.open('bible-notes-offline', 4)
    request.onerror = () => resolve(request.error?.name ?? 'unknown')
    request.onsuccess = () => { request.result.close(); resolve('opened') }
  }))).toBe('VersionError')
  await page.getByRole('link', { name: /Draft from v4/ }).click()
  await expect(page.getByRole('textbox', { name: /Sermon notes/ })).toHaveText('Unfinished sermon from the old app')
  expect(await pb.collection('sermons').getFullList()).toHaveLength(0)
})
