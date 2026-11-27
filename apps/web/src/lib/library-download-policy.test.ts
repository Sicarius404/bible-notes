import assert from 'node:assert/strict'
import test from 'node:test'
// @ts-expect-error TS5097 - these tests are executed directly by Node.
import { libraryDownloadAccess } from './library-download-policy.ts'

test('the default allows automatic downloads on Wi-Fi, mobile data and unknown connections', () => {
  for (const type of ['wifi', 'cellular', undefined]) {
    assert.equal(libraryDownloadAccess('any', type), 'automatic')
  }
})

test('Wi-Fi only waits on known non-Wi-Fi connections and requires a manual download when the type is unknown', () => {
  assert.equal(libraryDownloadAccess('wifi-only', 'wifi'), 'automatic')
  for (const type of ['cellular', 'ethernet', 'none', 'mixed']) {
    assert.equal(libraryDownloadAccess('wifi-only', type), 'wait-for-wifi')
  }
  for (const type of [undefined, 'unknown']) {
    assert.equal(libraryDownloadAccess('wifi-only', type), 'manual')
  }
})
