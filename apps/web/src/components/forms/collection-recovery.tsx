import { getContentPreview } from '@bible-notes/shared'
import OfflineLink from '@/components/navigation/offline-link'
import { noteCollections, type NoteCollection, type collectionRecoveryLinks } from '@/lib/offline-collections'

export default function CollectionRecovery({ collection, links }: {
  collection: NoteCollection
  links: ReturnType<typeof collectionRecoveryLinks>
}) {
  if (!links.length) return null
  return <section className="space-y-2">
    <h3 className="font-semibold">Other local work</h3>
    <ul className="space-y-2">
      {links.map(({ id, values }) => (
        <li key={id}>
          <OfflineLink href={`${noteCollections[collection].path}/${id}`} className="text-primary underline">
            {values.title || values.topic || getContentPreview(values.content, 80) || values.date}
          </OfflineLink>
        </li>
      ))}
    </ul>
  </section>
}
