import assert from 'node:assert/strict'
import test from 'node:test'
import { getPocketBase, resetPocketBase } from '../src/client.ts'

test('a delayed 401 from the old token does not clear a new authenticated session', async (t) => {
  const pb = getPocketBase('http://127.0.0.1:8090')
  t.after(resetPocketBase)
  const old = { id: 'first-owner', collectionId: 'users', collectionName: 'users' }
  const current = { ...old, id: 'second-owner' }
  pb.authStore.save('old-token', old)
  let respond!: (response: Response) => void
  let sent!: () => void
  const started = new Promise<void>(resolve => { sent = resolve })
  const pending = pb.send('/api/collections/sermons/records', {
    fetch(_url, init) {
      assert.equal(new Headers(init?.headers).get('Authorization'), 'old-token')
      sent()
      return new Promise<Response>(resolve => { respond = resolve })
    },
  })
  await started
  pb.authStore.save('new-token', current)
  respond(new Response(JSON.stringify({ status: 401, message: 'Rejected old session' }), { status: 401 }))
  await assert.rejects(pending, { status: 401 })
  assert.equal(pb.authStore.token, 'new-token')
  assert.equal(pb.authStore.record?.id, 'second-owner')
})

test('a 401 on the remembered account leaves its local owner identity available', async (t) => {
  const pb = getPocketBase('http://127.0.0.1:8090')
  t.after(resetPocketBase)
  pb.authStore.save('revoked-token', { id: 'remembered-owner', collectionId: 'users', collectionName: 'users' })
  await assert.rejects(pb.send('/api/collections/sermons/records', {
    fetch: async () => new Response(null, { status: 401 }),
  }), { status: 401 })
  assert.equal(pb.authStore.record?.id, 'remembered-owner')
  assert.equal(pb.authStore.token, 'revoked-token')
})
