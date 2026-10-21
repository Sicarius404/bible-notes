import assert from 'node:assert/strict'
import test from 'node:test'

// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { safeRedirectPath } from './safe-redirect.ts'

test('allows same-origin absolute paths', () => {
  assert.equal(safeRedirectPath('/bible-notes'), '/bible-notes')
  assert.equal(safeRedirectPath('/bible-notes?page=2'), '/bible-notes?page=2')
})

test('rejects absolute and protocol-relative URLs', () => {
  assert.equal(safeRedirectPath('https://evil.com'), '/')
  assert.equal(safeRedirectPath('//evil.com'), '/')
  assert.equal(safeRedirectPath('http://evil.com/x'), '/')
})

test('rejects backslash tricks and control characters', () => {
  assert.equal(safeRedirectPath('/\\evil.com'), '/')
  assert.equal(safeRedirectPath('/a\u0000b'), '/')
})

test('falls back for empty input and honours a custom fallback', () => {
  assert.equal(safeRedirectPath(null), '/')
  assert.equal(safeRedirectPath(''), '/')
  assert.equal(safeRedirectPath(undefined, '/home'), '/home')
  assert.equal(safeRedirectPath('//evil.com', '/home'), '/home')
})

test('allows nested and percent-encoded same-origin paths', () => {
  assert.equal(safeRedirectPath('/a/b/c'), '/a/b/c')
  assert.equal(safeRedirectPath('/%2F%2Fevil.com'), '/%2F%2Fevil.com')
})
