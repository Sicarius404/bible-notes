import { getPocketBase, escapeFilterValue } from './client'
import type { LegacySermon } from '@bible-notes/shared'

export type LegacySermonInput = Pick<LegacySermon, 'title' | 'date' | 'pastor' | 'campus' | 'service_type' | 'content' | 'source_id'>

export async function createLegacySermon(data: LegacySermonInput): Promise<LegacySermon> {
  const pb = getPocketBase()
  return await pb.collection('legacy_sermons').create({ ...data, user_id: pb.authStore.record?.id }) as unknown as LegacySermon
}

export async function getLegacySermon(id: string): Promise<LegacySermon> {
  return await getPocketBase().collection('legacy_sermons').getOne(id) as unknown as LegacySermon
}

export async function updateLegacySermon(id: string, data: Partial<LegacySermonInput>): Promise<LegacySermon> {
  return await getPocketBase().collection('legacy_sermons').update(id, data) as unknown as LegacySermon
}

export async function deleteLegacySermon(id: string): Promise<void> {
  await getPocketBase().collection('legacy_sermons').delete(id)
}

export async function listLegacySermons(search = '', page = 1) {
  const pb = getPocketBase()
  const user = pb.authStore.record?.id
  const filters = user ? [`user_id = '${escapeFilterValue(user)}'`] : []
  if (search) {
    const q = escapeFilterValue(search)
    filters.push(`(title ~ '${q}' || content ~ '${q}' || pastor ~ '${q}' || campus ~ '${q}')`)
  }
  const result = await pb.collection('legacy_sermons').getList(page, 20, { filter: filters.join(' && '), sort: '-date' })
  return { ...result, items: result.items as unknown as LegacySermon[] }
}
