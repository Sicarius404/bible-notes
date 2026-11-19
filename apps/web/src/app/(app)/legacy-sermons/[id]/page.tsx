'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getLegacySermon, updateLegacySermon, deleteLegacySermon } from '@bible-notes/pocketbase-client'
import { toDateInputValue } from '@bible-notes/shared'
import type { LegacySermon } from '@bible-notes/shared'
import HtmlContent from '@/components/content/html-content'
import RichTextEditor from '@/components/content/rich-text-editor'
import DeleteDialog from '@/components/delete-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'

type Draft = Pick<LegacySermon, 'title' | 'date' | 'pastor' | 'campus' | 'service_type' | 'content'>

export default function LegacySermonPage() {
  const id = useParams().id as string
  const router = useRouter()
  const client = useQueryClient()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const { data: sermon, isLoading, isError } = useQuery({ queryKey: ['legacy-sermon', id], queryFn: () => getLegacySermon(id) })
  const save = useMutation({ mutationFn: (data: Draft) => updateLegacySermon(id, data), onSuccess: (data) => { client.setQueryData(['legacy-sermon', id], data); client.invalidateQueries({ queryKey: ['legacy-sermons'] }); setDraft(null) } })
  const remove = useMutation({ mutationFn: () => deleteLegacySermon(id), onSuccess: () => { client.invalidateQueries({ queryKey: ['legacy-sermons'] }); router.push('/legacy-sermons') } })
  if (isLoading) return <p>Loading...</p>
  if (isError || !sermon) return <p>Could not load this legacy sermon. <Link href="/legacy-sermons">Back to legacy sermons</Link></p>
  const edit = () => setDraft({ title: sermon.title, date: toDateInputValue(sermon.date), pastor: sermon.pastor, campus: sermon.campus, service_type: sermon.service_type, content: sermon.content })
  return <div className="space-y-6">
    <Link className="text-sm text-muted-foreground" href="/legacy-sermons">← Legacy Sermons</Link>
    {draft ? <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(draft) }}>
      <div><Label htmlFor="title">Title</Label><Input id="title" required value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} /></div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div><Label htmlFor="date">Date</Label><Input id="date" type="date" required value={draft.date} onChange={e => setDraft({ ...draft, date: e.target.value })} /></div>
        <div><Label htmlFor="pastor">Pastor</Label><Input id="pastor" required value={draft.pastor} onChange={e => setDraft({ ...draft, pastor: e.target.value })} /></div>
        <div><Label htmlFor="campus">Campus</Label><Input id="campus" required value={draft.campus} onChange={e => setDraft({ ...draft, campus: e.target.value })} /></div>
        <div><Label htmlFor="service">Service</Label><select id="service" className="w-full rounded-md border bg-background p-2" value={draft.service_type} onChange={e => setDraft({ ...draft, service_type: e.target.value as Draft['service_type'] })}><option value="unknown">Unknown</option><option value="morning">Morning</option><option value="evening">Evening</option><option value="special">Special</option></select></div>
      </div>
      <Label>Notes</Label><RichTextEditor value={draft.content} onChange={content => setDraft({ ...draft, content })} />
      {save.isError && <p className="text-destructive">Could not save. Please try again.</p>}
      <div className="flex gap-2"><Button type="submit" disabled={save.isPending}>Save</Button><Button type="button" variant="outline" onClick={() => setDraft(null)}>Cancel</Button></div>
    </form> : <><div className="flex flex-wrap justify-between gap-3"><div><h2 className="text-2xl font-semibold">{sermon.title}</h2><p className="text-muted-foreground">{toDateInputValue(sermon.date)} · {sermon.pastor} · {sermon.campus} · {sermon.service_type === 'unknown' ? 'Unknown service' : sermon.service_type}</p></div><div className="flex gap-2"><Button variant="outline" onClick={edit}>Edit</Button><Button variant="destructive" onClick={() => setConfirmDelete(true)}>Delete</Button></div></div><Card><CardContent className="p-6"><HtmlContent html={sermon.content} /></CardContent></Card></>}
    <DeleteDialog isOpen={confirmDelete} title="Delete Legacy Sermon" description="Are you sure you want to delete this legacy sermon? This action cannot be undone." onConfirm={() => remove.mutate()} onCancel={() => setConfirmDelete(false)} isLoading={remove.isPending} error={remove.isError ? 'Could not delete this sermon.' : null} />
  </div>
}
