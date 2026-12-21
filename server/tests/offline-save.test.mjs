import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Actual route handlers and actual receipt migration, with an in-memory SQLite
// fixture standing in for the PocketBase record/HTTP adapters.
const id = 'abc123def456ghi'
const collections = ['bible_notes', 'sermons', 'small_group_notes', 'revelations', 'legacy_sermons']
function fixture(file, collection, initial, removeBeforeMigration = false) {
  const routes = new Map()
  const db = new DatabaseSync(':memory:')
  let writes = 0
  for (const name of collections) {
    db.exec(`CREATE TABLE "${name}" (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, payload TEXT NOT NULL)`)
  }
  db.exec('CREATE TABLE users (id TEXT PRIMARY KEY)')
  db.exec("INSERT INTO users (id) VALUES ('owner'), ('other')")
  if (initial) db.prepare(`INSERT INTO "${collection}" VALUES (?, ?, ?)`).run(id, initial.user_id, JSON.stringify(initial))

  if (removeBeforeMigration) db.prepare(`DELETE FROM "${collection}" WHERE id = ?`).run(id)

  class Record {
    data = {}
    getString(key) {
      const value = this.data[key]
      return Array.isArray(value) ? JSON.stringify(value) : value ?? ''
    }
    set(key, value) { this.data[key] = value }
    publicExport() { return { ...this.data } }
  }
  const sql = {
    newQuery(query) {
      const statement = db.prepare(query.replaceAll(/\{:(\w+)\}/g, ':$1'))
      let args = {}
      return {
        bind(params) { args = params; return this },
        execute() { statement.run() },
        one(result) { Object.assign(result, statement.get(args)) },
      }
    },
  }
  const tx = {
    db: () => sql,
    findCollectionByNameOrId: () => collection,
    findRecordsByFilter(name, filter, sort, limit, offset, params) {
      assert.equal(name, collection)
      assert.match(filter, /user_id = \{:owner\}/)
      const row = db.prepare(`SELECT payload FROM "${collection}" WHERE user_id = ? AND id = ?`).get(params.owner, params.id)
      if (!row) return []
      return [Object.assign(new Record(), { data: JSON.parse(row.payload) })]
    },
    save(record) {
      const note = { ...record.data, id: record.id ?? record.data.id, updated_at: String(writes + 1) }
      const existing = db.prepare(`SELECT id FROM "${collection}" WHERE id = ? AND user_id = ?`).get(note.id, note.user_id)
      if (existing) {
        db.prepare(`UPDATE "${collection}" SET payload = ? WHERE id = ?`).run(JSON.stringify(note), note.id)
      } else {
        db.prepare(`INSERT INTO "${collection}" VALUES (?, ?, ?)`).run(note.id, note.user_id, JSON.stringify(note))
      }
      record.data = note
      writes++
    },
  }
  runInNewContext(readFileSync(new URL('../pb_migrations/014_note_creation_receipts.js', import.meta.url), 'utf8'), {
    migrate(up) { up(tx) },
  })
  const helper = { exports: {} }
  runInNewContext(readFileSync(new URL('../hooks/note-creation-receipts.js', import.meta.url), 'utf8'), {
    exports: helper.exports,
    DynamicModel: class { constructor(shape) { Object.assign(this, shape) } },
  })
  runInNewContext(readFileSync(new URL(`../hooks/${file}.pb.js`, import.meta.url), 'utf8'), {
    routerAdd(method, path, handler) { routes.set(method, handler) },
    onRecordCreateRequest() {}, onRecordUpdateRequest() {},
    require: () => helper.exports, __hooks: '../hooks',
    $apis: { requireAuth: () => {} }, $app: {
      runInTransaction(run) {
        db.exec('BEGIN')
        try {
          const value = run(tx)
          db.exec('COMMIT')
          return value
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      },
    }, Record, BadRequestError: Error, NotFoundError: Error,
  })
  return {
    send(body, owner = 'owner', method = collection === 'bible_notes' ? 'PATCH' : 'POST') {
      return routes.get(method)({
        request: { pathValue: (key) => ({ collection, id })[key] },
        requestInfo: () => ({ body }), auth: { id: owner },
        json: (status, data) => ({ status, data }),
      })
    },
    delete: (noteId = id) => db.prepare(`DELETE FROM "${collection}" WHERE id = ?`).run(noteId),
    insertDirect(owner = 'owner', noteId = id) {
      db.prepare(`INSERT INTO "${collection}" VALUES (?, ?, ?)`).run(noteId, owner, JSON.stringify({ id: noteId, user_id: owner }))
    },
    deleteAccount: (owner) => db.prepare('DELETE FROM users WHERE id = ?').run(owner),
    hasReceipt: (owner = 'owner', noteId = id) => helper.exports.hasNoteCreationReceipt(tx, collection, owner, noteId),
    count: () => db.prepare(`SELECT COUNT(*) AS n FROM "${collection}"`).get().n,
    writes: () => writes,
  }
}

const values = { date: '2026-11-27', content: 'Submitted' }
for (const [collection, fields] of Object.entries({
  sermons: { title: 'Message', pastor: 'A', service_type: 'morning', campus: 'North' },
  small_group_notes: { topic: 'Discussion', attendees: 'A, B' },
  revelations: {},
  legacy_sermons: { title: 'Imported', pastor: 'B', service_type: 'unknown', campus: 'South' },
})) {
  test(`${collection} confirms lost responses once and refuses stale edits`, () => {
    const db = fixture('collection-offline', collection)
    const create = { base: null, values: { ...values, ...fields }, revision: 'create', copyFrom: 'old123def456ghi' }
    const base = db.send(create).data
    assert.equal(db.send(create).status, 200)
    assert.equal(db.writes(), 1)
    const edit = { base, values: { ...create.values, content: 'Edited' }, revision: 'edit' }
    assert.equal(db.send(edit).status, 200)
    assert.equal(db.send(edit).status, 200)
    assert.equal(db.send({ ...edit, revision: 'stale' }).status, 409)
    assert.equal(db.send(edit, 'other').data.code, 'offline_note_missing')
    assert.equal(db.writes(), 2)
  })

  test(`${collection} retry cannot resurrect a deleted create`, () => {
    const db = fixture('collection-offline', collection)
    const create = { base: null, values: { ...values, ...fields }, revision: 'create', copyFrom: 'old123def456ghi' }
    assert.equal(db.send(create).status, 200) // Pretend the client never receives this reply.
    db.delete()
    const retry = db.send(create)
    assert.equal(retry.status, 404)
    assert.equal(retry.data.code, 'offline_note_deleted')
    assert.equal(db.count(), 0)
    assert.equal(db.writes(), 1)
  })
}

test('Bible Notes compare verse references even when timestamps match and confirm only the submitted revision', () => {
  const base = { ...values, title: 'Study', verse_refs: ['John 1:1'], id, user_id: 'owner', updated_at: '0' }
  const db = fixture('bible-note-offline', 'bible_notes', base)
  const edit = { base, values: { ...base, content: 'Edited' }, revision: 'edit' }
  assert.equal(db.send({ ...edit, base: { ...base, verse_refs: [] } }).status, 409)
  assert.equal(db.send(edit).status, 200)
  assert.equal(db.send(edit).status, 200)
  assert.equal(db.send({ ...edit, revision: 'another' }).status, 409)
  assert.equal(db.send(edit, 'other').data.code, 'bible_note_missing')
  assert.equal(db.writes(), 1)
})

test('Bible Note guarded create confirms retries, preserves conflicts, and does not undo a deletion', () => {
  const db = fixture('bible-note-offline', 'bible_notes')
  const create = { values: { ...values, title: 'Study', verse_refs: ['John 1:1'] }, revision: 'create' }
  const base = db.send(create, 'owner', 'POST').data
  assert.equal(db.send(create, 'owner', 'POST').status, 200)
  assert.equal(db.writes(), 1)
  const edit = { base, values: { ...create.values, title: 'Remote change' }, revision: 'edit' }
  assert.equal(db.send(edit).status, 200)
  const changed = db.send(create, 'owner', 'POST')
  assert.equal(changed.status, 409)
  assert.equal(changed.data.data.note.title, 'Remote change')
  db.delete()
  assert.equal(db.send(create, 'owner', 'POST').data.code, 'bible_note_deleted')
  assert.equal(db.send(edit).data.code, 'bible_note_deleted')
  assert.equal(db.send(edit, 'other').data.code, 'bible_note_missing')
  assert.equal(db.count(), 0)
  assert.equal(db.writes(), 2)
})

test('receipts backfill old records, cover direct legacy creates and are scoped to the owner', () => {
  const old = { ...values, title: 'Study', verse_refs: ['John 1:1'], user_id: 'owner', id }
  const db = fixture('bible-note-offline', 'bible_notes', old)
  const freshId = 'new123def456ghi'
  db.insertDirect('owner', freshId)
  assert.equal(db.hasReceipt(), true)
  assert.equal(db.hasReceipt('owner', freshId), true)
  assert.equal(db.hasReceipt('other'), false)
  db.delete(freshId)
  assert.throws(() => db.insertDirect('owner', freshId), /deleted note ID cannot be reused/i)
  db.delete()
  assert.throws(() => db.insertDirect('owner'), /deleted note ID cannot be reused/i)
  db.insertDirect('other')
  assert.equal(db.hasReceipt('other'), true)
  db.deleteAccount('owner')
  assert.equal(db.hasReceipt('owner'), false)
  assert.equal(db.hasReceipt('other'), true)
})

test('pre-receipt sermon edit remains unavailable rather than being recreated or proven deleted', () => {
  const original = { ...values, id, user_id: 'owner', updated_at: '0', title: '?', pastor: 'P', campus: 'C', service_type: 'morning' }
  const db = fixture('collection-offline', 'sermons', original, true)
  const edit = { base: original, values: { ...original, content: 'Preserve this draft' }, revision: 'edit' }
  const missing = db.send(edit)
  assert.equal(missing.status, 404)
  assert.equal(missing.data.code, 'offline_note_missing')
  assert.equal(missing.data.data, undefined)
  assert.deepEqual(db.send(edit, 'other').data, missing.data)
  assert.equal(db.count(), 0)
  assert.equal(db.writes(), 0)
})

test('pre-receipt Bible Note edit reports unavailable without exporting data or writing', () => {
  const original = { ...values, id, user_id: 'owner', updated_at: '0', title: 'Study', verse_refs: ['John 1:1'] }
  const db = fixture('bible-note-offline', 'bible_notes', original, true)
  const edit = { base: original, values: { ...original, content: 'Preserve this draft' }, revision: 'edit' }
  const missing = db.send(edit)
  assert.equal(missing.status, 404)
  assert.equal(missing.data.code, 'bible_note_missing')
  assert.equal(missing.data.data, undefined)
  assert.deepEqual(db.send(edit, 'other').data, missing.data)
  assert.equal(db.count(), 0)
  assert.equal(db.writes(), 0)
})
