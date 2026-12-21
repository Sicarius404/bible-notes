import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const path = value => fileURLToPath(new URL(value, import.meta.url))
const from = process.env.PB_UPGRADE_FROM
const to = process.env.PB_UPGRADE_TO
const migrations = path('../pb_migrations/')
const hooks = path('../hooks/')
const fixturePassword = randomUUID()
const ownerEmail = 'pocketbase-upgrade-owner@example.com'
const otherEmail = 'pocketbase-upgrade-other@example.com'
const adminEmail = 'pocketbase-upgrade-admin@example.com'
const adminPassword = randomUUID()
const notes = {
  bible_notes: { title: 'Bible note', verse_refs: ['John 1:1'] },
  sermons: { title: 'Sunday service', pastor: 'Fixture', service_type: 'morning', campus: 'Fixture campus' },
  small_group_notes: { topic: 'Discussion', attendees: 'Fixtures' },
  revelations: {},
  legacy_sermons: { title: 'Archived sermon', pastor: 'Fixture', service_type: 'unknown', campus: 'Fixture campus' },
}
const common = { date: '2026-11-27', content: '<p>Synthetic note</p>' }
const fixtureId = () => randomUUID().replaceAll('-', '').slice(0, 15)
const receipts = data => {
  const db = new DatabaseSync(join(data, 'data.db'), { readOnly: true })
  try {
    return {
      triggers: db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND (name LIKE '%offline_note_id' OR name LIKE '%offline_note_creation%') ORDER BY name").all().map(row => row.name),
      rows: db.prepare('SELECT collection_name, owner_id, note_id FROM offline_note_creation_receipts ORDER BY collection_name, owner_id, note_id').all(),
    }
  } finally {
    db.close()
  }
}

async function serve(registerStop, bin, data) {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = listener.address().port
  await new Promise((accept, reject) => listener.close(error => error ? reject(error) : accept()))
  const url = `http://127.0.0.1:${port}`
  const child = spawn(bin, ['serve', `--http=127.0.0.1:${port}`, `--dir=${data}`,
    `--hooksDir=${hooks}`, `--migrationsDir=${migrations}`, '--automigrate=false'])
  const closed = once(child, 'close')
  let log = ''
  child.stdout.on('data', chunk => { log += chunk })
  child.stderr.on('data', chunk => { log += chunk })
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
  }
  registerStop(stop)
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) break
    try {
      if ((await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(500) })).ok) {
        return { url, stop }
      }
    } catch { /* not listening yet */ }
    await delay(100)
  }
  assert.fail(`PocketBase did not start: ${log}`)
}

async function api(url, pathname, { method = 'GET', token, body, status = 200 } = {}) {
  const headers = {}
  if (token) headers.Authorization = token
  if (body) headers['Content-Type'] = 'application/json'
  const response = await fetch(`${url}/api/${pathname}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(5_000),
  })
  const payload = await response.text()
  assert.equal(response.status, status, `${method} ${pathname}: ${payload}`)
  return payload ? JSON.parse(payload) : undefined
}

function backup(url, out) {
  execFileSync(path('../../scripts/backup.sh'), ['--output-dir', out], {
    env: { ...process.env, POCKETBASE_URL: url, POCKETBASE_ADMIN_EMAIL: adminEmail, POCKETBASE_ADMIN_PASSWORD: adminPassword },
  })
  const archives = readdirSync(out).filter(name => name.endsWith('.zip'))
  assert.equal(archives.length, 1)
  return join(out, archives[0])
}

function restore(archive, data) {
  mkdirSync(data)
  execFileSync(path('../../scripts/restore.sh'), [archive, '--data-dir', data, '--offline'], { input: 'RESTORE\n' })
}

const records = name => `collections/${name}/records`
const authPath = 'collections/users/auth-with-password'
const credentials = { identity: ownerEmail, password: fixturePassword }

test('upgrades a populated 0.37.2 database and restores backups with 0.43.3', {
  skip: !from || !to ? 'Set PB_UPGRADE_FROM and PB_UPGRADE_TO to local PocketBase binaries' : false,
  timeout: 120_000,
}, async t => {
  const oldBin = resolve(from)
  const newBin = resolve(to)
  assert.match(execFileSync(oldBin, ['--version'], { encoding: 'utf8' }), /version 0\.37\.2\s*$/)
  assert.match(execFileSync(newBin, ['--version'], { encoding: 'utf8' }), /version 0\.43\.3\s*$/)
  const work = mkdtempSync(join(tmpdir(), 'bible-notes-upgrade-'))
  const stops = []
  const launch = (bin, data) => serve(stop => stops.push(stop), bin, data)
  t.after(async () => {
    await Promise.allSettled(stops.map(stop => stop()))
    rmSync(work, { recursive: true, force: true })
  })
  const oldData = join(work, 'old')
  execFileSync(oldBin, ['superuser', 'upsert', adminEmail, adminPassword, `--dir=${oldData}`, `--migrationsDir=${migrations}`])
  const old = await launch(oldBin, oldData)
  const owner = await api(old.url, records('users'), {
    method: 'POST', body: { email: ownerEmail, name: 'Fixture Owner', password: fixturePassword, passwordConfirm: fixturePassword },
  })
  const stranger = await api(old.url, records('users'), {
    method: 'POST', body: { email: otherEmail, name: 'Fixture Other', password: fixturePassword, passwordConfirm: fixturePassword },
  })
  const { token } = await api(old.url, authPath, { method: 'POST', body: credentials })
  const saved = new Map()
  for (const [name, values] of Object.entries(notes)) {
    const note = await api(old.url, records(name), {
      method: 'POST', token, body: { ...common, ...values, user_id: owner.id },
    })
    saved.set(name, note)
  }
  const deletedBible = fixtureId()
  const deletedSermon = fixtureId()
  const bibleRoute = `bible-notes/${deletedBible}/offline-create`
  const sermonRoute = `offline-notes/sermons/${deletedSermon}`
  const bibleCreate = { values: { ...common, ...notes.bible_notes }, revision: 'before-upgrade-create' }
  const sermonCreate = { base: null, values: { ...common, ...notes.sermons }, revision: 'before-upgrade-create' }
  await api(old.url, bibleRoute, { method: 'POST', token, body: bibleCreate })
  await api(old.url, sermonRoute, { method: 'POST', token, body: sermonCreate })
  for (const [name, id] of [['bible_notes', deletedBible], ['sermons', deletedSermon]]) {
    await api(old.url, `${records(name)}/${id}`, { method: 'DELETE', token, status: 204 })
  }
  const preUpgrade = backup(old.url, join(work, 'pre-upgrade'))
  await old.stop()
  const before = receipts(oldData)
  assert.equal(before.triggers.length, 11)
  assert.equal(before.rows.length, 7)

  const upgradedData = join(work, 'upgraded')
  restore(preUpgrade, upgradedData)
  const upgraded = await launch(newBin, upgradedData)
  assert.deepEqual(receipts(upgradedData), before)
  const { token: current, record: user } = await api(upgraded.url, authPath, { method: 'POST', body: credentials })
  assert.equal(user.id, owner.id)
  const { token: other, record: otherUser } = await api(upgraded.url, authPath, {
    method: 'POST', body: { ...credentials, identity: otherEmail },
  })
  assert.equal(otherUser.id, stranger.id)
  for (const [name, note] of saved.entries()) {
    const pathname = `${records(name)}/${note.id}`
    const record = await api(upgraded.url, pathname, { token: current })
    assert.equal(record.content, common.content)
    assert.equal(record.user_id, owner.id)
    await api(upgraded.url, pathname, { token: other, status: 404 })
  }

  // Prior deleted IDs cannot be resurrected; the old receipts and protective
  // trigger are both still in effect after upstream system migrations.
  const retryBible = await api(upgraded.url, bibleRoute, { method: 'POST', token: current, body: bibleCreate, status: 404 })
  const retrySermon = await api(upgraded.url, sermonRoute, { method: 'POST', token: current, body: sermonCreate, status: 404 })
  assert.equal(retryBible.code, 'bible_note_deleted')
  assert.equal(retrySermon.code, 'offline_note_deleted')
  await api(upgraded.url, records('bible_notes'), {
    method: 'POST', token: current, body: { ...bibleCreate.values, id: deletedBible, user_id: owner.id }, status: 400,
  })

  const id = fixtureId()
  const route = `offline-notes/sermons/${id}`
  const create = { ...sermonCreate, revision: 'after-upgrade-create' }
  const created = await api(upgraded.url, route, { method: 'POST', token: current, body: create })
  assert.deepEqual(await api(upgraded.url, route, { method: 'POST', token: current, body: create }), created)
  const edited = { base: created, values: { ...create.values, title: 'Edited after upgrade' }, revision: 'after-upgrade-edit' }
  const result = await api(upgraded.url, route, { method: 'POST', token: current, body: edited })
  assert.deepEqual(await api(upgraded.url, route, { method: 'POST', token: current, body: edited }), result)
  assert.equal(result.title, edited.values.title)
  assert.equal(result.id, id)
  await api(upgraded.url, `${records('sermons')}/${id}`, { method: 'DELETE', token: current, status: 204 })
  assert.equal((await api(upgraded.url, route, { method: 'POST', token: current, body: create, status: 404 })).code, 'offline_note_deleted')

  const afterUpgrade = backup(upgraded.url, join(work, 'after-upgrade'))
  await upgraded.stop()
  assert.equal(receipts(upgradedData).rows.length, before.rows.length + 1)
  const restoredData = join(work, 'restored')
  restore(afterUpgrade, restoredData)
  const restored = await launch(newBin, restoredData)
  assert.deepEqual(receipts(restoredData), receipts(upgradedData))
  const { token: restoredToken } = await api(restored.url, authPath, { method: 'POST', body: credentials })
  assert.equal((await api(restored.url, `${records('bible_notes')}/${saved.get('bible_notes').id}`, { token: restoredToken })).title, notes.bible_notes.title)
  await restored.stop()

  const rollbackData = join(work, 'rollback-rehearsal')
  restore(preUpgrade, rollbackData)
  const rollback = await launch(oldBin, rollbackData)
  assert.deepEqual(receipts(rollbackData), before)
  assert.equal((await api(rollback.url, authPath, { method: 'POST', body: credentials })).record.id, owner.id)
  await rollback.stop()
})
