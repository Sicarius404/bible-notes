import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Sermon } from '@bible-notes/shared'
import {
  acknowledgeCollectionSave, claimCollectionDraft, collectionConflictToken, currentCollectionDraft, hasMeaningfulSermon,
  queueCollectionSave, recoverLegacySermonDraft, removeCollectionRecord, searchCollection,
  type CollectionSubmission, type OfflineCollection,
// @ts-expect-error TS5097 - these tests are executed directly by Node.
} from './offline-collections.ts'

const record = (title: string, updated_at = '2026-12-21 14:00:00.000Z'): Sermon => ({
  id: 'fixture12345678', user_id: 'user12345678901', title, pastor: 'P', campus: 'C',
  service_type: 'morning', date: '2026-12-21', content: '<p>Notes</p>',
  created_at: '2026-12-21 13:00:00.000Z', updated_at,
})
function revision(session: string, value: string, base: Sermon | null = record('Original')): CollectionSubmission {
  return { session, id: record('').id, revision: value, base,
    values: { date: '2026-12-21', content: value, title: 'Test' } }
}
const snapshot = (work: OfflineCollection['work'] = {}): OfflineCollection => ({ library: null, records: {}, work })

test('independent edits never consume another tab draft or get silently rebased', () => {
  const first = { ...revision('tab A', 'A'), attempted: true }
  const second = revision('tab B', 'B')
  const fromA = { ...first, values: { ...first.values } }
  const fromB = { values: second.values, base: second.base }
  const work = queueCollectionSave({ queued: first, drafts: { 'tab A': fromA, 'tab B': fromB } }, second)
  assert.equal(work.queued, first)
  assert.deepEqual(work.drafts, { 'tab A': fromA })
  assert.deepEqual(work.competing, [second])
  const saved = record('A', '2026-12-21 14:00:01.000Z')
  const confirmed = acknowledgeCollectionSave(snapshot({ [first.id]: work }), first.id, first.revision, saved)
  assert.deepEqual(confirmed.work[first.id].queued?.base, second.base)
  assert.equal(confirmed.work[first.id].queued?.values.content, 'B')
  assert.equal(confirmed.work[first.id].drafts?.['tab A'].values.content, 'A')
})

test('a reopened editor explicitly editing the queued local version can continue after its acknowledgement', () => {
  const first = { ...revision('tab A', 'A', null), attempted: true }
  const second = { ...revision('tab B', 'B', null), afterRevision: first.revision }
  const work = queueCollectionSave({ queued: first }, second)
  const saved = record('A', '2026-12-21 14:00:01.000Z')
  const confirmed = acknowledgeCollectionSave(snapshot({ [first.id]: work }), first.id, first.revision, saved)
  assert.deepEqual(confirmed.work[first.id].queued?.base, saved)
})

test('a delayed acknowledgement cannot roll back newer data or revive a confirmed deletion', () => {
  const job = revision('editor', 'old')
  const latest = record('new', '2026-12-21 14:00:02.000Z')
  const before: OfflineCollection = { library: [latest], records: { [latest.id]: latest }, work: { [latest.id]: { queued: job } } }
  const after = acknowledgeCollectionSave(before, latest.id, job.revision, record('old'))
  assert.deepEqual(after.library, [latest])
  assert.equal(after.records[latest.id], latest)
  const deleted = removeCollectionRecord(before, latest.id)
  const delayed = acknowledgeCollectionSave(deleted, latest.id, job.revision, record('old'))
  assert.deepEqual(delayed.library, [])
  assert.equal(delayed.records[latest.id], undefined)
})

test('conflict tokens cover the reviewed queued revision, server and any competing saves', () => {
  const queued = revision('A', 'A')
  const conflict = { server: record('Server') }
  const current = { queued, conflict }
  const token = collectionConflictToken(current)
  assert.ok(token)
  assert.notEqual(collectionConflictToken({ ...current, next: revision('A', 'B') }), token)
  assert.notEqual(collectionConflictToken({ ...current, competing: [revision('B', 'B')] }), token)
  assert.notEqual(collectionConflictToken({ ...current, conflict: { server: null } }), token)
})

test('untitled sermon notes are meaningful but empty editor markup and placeholders are not', () => {
  assert.equal(hasMeaningfulSermon({ date: '2026-12-21', content: '<p>&nbsp;</p>', title: '?' }), false)
  assert.equal(hasMeaningfulSermon({ date: '2026-12-21', content: '<p>Something from church</p>' }), true)
})

test('a newer persisted sermon wins over an earlier recoverable draft, and its original tab can still access it', () => {
  const earlier = { base: record('Original'), values: revision('B', 'B draft').values, savedAt: 1, revision: 'draft B' }
  const work = { drafts: { B: earlier }, lastSubmittedAt: 2 }
  assert.equal(currentCollectionDraft(work, 'new tab'), undefined)
  assert.equal(currentCollectionDraft(work, 'B')?.draft, earlier)
  const claim = { owner: 'B', draft: earlier }
  const concurrentlyUpdated = { ...work, drafts: { B: { ...earlier, revision: 'new draft B' } } }
  assert.deepEqual(claimCollectionDraft(concurrentlyUpdated, 'new tab', claim), concurrentlyUpdated)
  assert.deepEqual(claimCollectionDraft(work, 'new tab', claim).drafts, {})
})

test('an upgraded sermon draft gains a durable recovery link without creating an upload', () => {
  const draft = { base: null, values: revision('old', 'Existing draft').values }
  const state = recoverLegacySermonDraft(snapshot({ new: { draft } }), () => 'recovered123456')
  assert.equal(state.work.new, undefined)
  assert.equal(state.work.recovered123456.draft, draft)
  assert.equal(state.work.recovered123456.queued, undefined)
  assert.equal(recoverLegacySermonDraft(state, () => 'never'), state)
})

test('copying an unavailable original does not permanently mark its original ID deleted', () => {
  const original = record('Original')
  const copied = { ...record('Copied'), id: 'copied123456789' }
  const queued = { ...revision('editor', 'copy'), id: copied.id }
  const state = snapshot({ [original.id]: { queued, copyingUnavailable: true } })
  const settled = acknowledgeCollectionSave(state, original.id, queued.revision, copied)
  assert.equal(settled.work[original.id]?.deleted, undefined)
  assert.equal(settled.work[original.id]?.saved?.id, copied.id)
  assert.equal(settled.work[copied.id]?.saved?.id, copied.id)
  assert.equal(settled.deletedIds?.[original.id], undefined)
})

test('offline sermon search combines service type with title, content, pastor and campus', () => {
  const morning = { ...record('Dawn'), pastor: "O'Neil", campus: 'Hillside' }
  const evening = { ...morning, service_type: 'evening' as const, id: 'evening12345678' }
  for (const search of ['dawn', 'NOTES', "o'neil", 'hill']) {
    const result = searchCollection([morning, evening], { search, service_type: 'evening' })
    assert.deepEqual(result.items, [evening])
    assert.equal(result.totalItems, 1)
  }
  assert.equal(searchCollection([morning], { search: 'absent' }).totalItems, 0)
})
