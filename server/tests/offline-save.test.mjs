import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Exercise the actual PocketBase route callbacks with an in-memory record.
// The production PWA suite separately exercises the SDK, database and auth.
const id = 'abc123def456ghi'
function fixture(file, collection, initial) {
  let route
  let row = initial
  let writes = 0
  class Record {
    data = {}
    getString(key) {
      const value = this.data[key]
      return Array.isArray(value) ? JSON.stringify(value) : value ?? ''
    }
    set(key, value) { this.data[key] = value }
    publicExport() { return { ...this.data } }
  }
  const tx = {
    findCollectionByNameOrId: () => collection,
    findRecordsByFilter(name, filter, sort, limit, offset, params) {
      assert.equal(name, collection)
      assert.match(filter, /user_id = \{:owner\}/)
      if (!row || row.user_id !== params.owner || row.id !== params.id) return []
      return [Object.assign(new Record(), { data: { ...row } })]
    },
    save(record) { record.data = row = { ...record.data, id: record.id ?? record.data.id, updated_at: String(++writes) } },
  }
  runInNewContext(readFileSync(new URL(`../hooks/${file}.pb.js`, import.meta.url), 'utf8'), {
    routerAdd(method, path, handler) { route = handler },
    onRecordCreateRequest() {}, onRecordUpdateRequest() {},
    $apis: { requireAuth: () => {} }, $app: { runInTransaction: (run) => run(tx) }, Record, BadRequestError: Error, NotFoundError: Error,
  })
  return {
    send(body, owner = 'owner') {
      return route({
        request: { pathValue: (key) => ({ collection, id })[key] },
        requestInfo: () => ({ body }), auth: { id: owner },
        json: (status, data) => ({ status, data }),
      })
    },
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
    assert.equal(db.send(edit, 'other').status, 404)
    assert.equal(db.writes(), 2)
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
  assert.equal(db.send(edit, 'other').status, 404)
  assert.equal(db.writes(), 1)
})
