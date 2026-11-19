import { getPocketBase, escapeFilterValue } from './client'
import type { BibleNote, SmallGroupNote, Sermon, LegacySermon, Revelation } from '@bible-notes/shared'
import { createBibleNote } from './bible-notes'
import { createSmallGroupNote } from './small-groups'
import { createSermon } from './sermons'
import { createRevelation } from './revelations'
import { createLegacySermon } from './legacy-sermons'

export interface ExportData {
  exported_at: string
  bible_notes: BibleNote[]
  small_group_notes: SmallGroupNote[]
  sermons: Sermon[]
  legacy_sermons?: LegacySermon[]
  revelations: Revelation[]
}

export interface ImportResult {
  bible_notes: number
  small_group_notes: number
  sermons: number
  legacy_sermons: number
  legacy_skipped: number
  revelations: number
  errors: string[]
}

export async function exportAllData(): Promise<ExportData> {
  const pb = getPocketBase()
  const userId = pb.authStore.record?.id
  if (!userId) throw new Error('Not authenticated')

  const [notes, groups, sermons, legacySermons, revelations] = await Promise.all([
    pb.collection('bible_notes').getFullList({ filter: `user_id = '${escapeFilterValue(userId)}'`, sort: '-date' }),
    pb.collection('small_group_notes').getFullList({ filter: `user_id = '${escapeFilterValue(userId)}'`, sort: '-date' }),
    pb.collection('sermons').getFullList({ filter: `user_id = '${escapeFilterValue(userId)}'`, sort: '-date' }),
    pb.collection('legacy_sermons').getFullList({ filter: `user_id = '${escapeFilterValue(userId)}'`, sort: '-date' }),
    pb.collection('revelations').getFullList({ filter: `user_id = '${escapeFilterValue(userId)}'`, sort: '-date' }),
  ])

  return {
    exported_at: new Date().toISOString(),
    bible_notes: notes as unknown as BibleNote[],
    small_group_notes: groups as unknown as SmallGroupNote[],
    sermons: sermons as unknown as Sermon[],
    legacy_sermons: legacySermons as unknown as LegacySermon[],
    revelations: revelations as unknown as Revelation[],
  }
}

export async function importData(data: ExportData): Promise<ImportResult> {
  const result: ImportResult = {
    bible_notes: 0,
    small_group_notes: 0,
    sermons: 0,
    legacy_sermons: 0,
    legacy_skipped: 0,
    revelations: 0,
    errors: [],
  }

  if (data.bible_notes) {
    for (const note of data.bible_notes) {
      try {
        const title = note.title || (note.verse_refs?.[0]) || note.content?.slice(0, 40).trim() || 'Untitled Note'
        await createBibleNote({
          title,
          date: note.date,
          verse_refs: note.verse_refs || [],
          content: note.content,
        })
        result.bible_notes++
      } catch (err) {
        result.errors.push(`Bible note (${note.date}): ${err}`)
      }
    }
  }

  if (data.small_group_notes) {
    for (const note of data.small_group_notes) {
      try {
        await createSmallGroupNote({
          date: note.date,
          topic: note.topic,
          attendees: note.attendees,
          content: note.content,
        })
        result.small_group_notes++
      } catch (err) {
        result.errors.push(`Small group (${note.topic}): ${err}`)
      }
    }
  }

  if (data.sermons) {
    for (const sermon of data.sermons) {
      try {
        await createSermon({
          date: sermon.date,
          title: sermon.title,
          pastor: sermon.pastor,
          campus: sermon.campus,
          service_type: sermon.service_type,
          content: sermon.content,
        })
        result.sermons++
      } catch (err) {
        result.errors.push(`Sermon (${sermon.title}): ${err}`)
      }
    }
  }

  if (data.legacy_sermons?.length) {
    const pb = getPocketBase()
    const userId = pb.authStore.record?.id
    if (!userId) throw new Error('Not authenticated')
    const existing = await pb.collection('legacy_sermons').getFullList({
      filter: `user_id = '${escapeFilterValue(userId)}'`, fields: 'source_id',
    })
    const sources = new Set(existing.map((record) => record.source_id).filter(Boolean))
    for (const sermon of data.legacy_sermons) {
      if (sermon.source_id && sources.has(sermon.source_id)) {
        result.legacy_skipped++
        continue
      }
      try {
        await createLegacySermon({
          date: sermon.date, title: sermon.title, pastor: sermon.pastor || 'Unknown',
          campus: sermon.campus || 'Unknown', service_type: sermon.service_type || 'unknown',
          content: sermon.content, source_id: sermon.source_id,
        })
        if (sermon.source_id) sources.add(sermon.source_id)
        result.legacy_sermons++
      } catch (err) {
        result.errors.push(`Legacy sermon (${sermon.title}): ${err}`)
      }
    }
  }

  if (data.revelations) {
    for (const rev of data.revelations) {
      try {
        await createRevelation({
          date: rev.date,
          content: rev.content,
        })
        result.revelations++
      } catch (err) {
        result.errors.push(`Revelation (${rev.date}): ${err}`)
      }
    }
  }

  return result
}
