// PocketBase can return null from getByName. Migration 005 treated that as
// an existing title field and skipped creating it on some databases.
migrate((app) => {
  const collection = app.findCollectionByNameOrId('bible_notes')
  if (collection.fields.getByName('title')) return

  collection.fields.add(new TextField({ name: 'title', required: true, max: 255 }))
  app.save(collection)

  for (const note of app.findAllRecords('bible_notes')) {
    const references = JSON.parse(note.getString('verse_refs') || '[]')
    const firstReference = Array.isArray(references) ? references[0] : ''
    const title = firstReference || note.getString('content').slice(0, 40).trim() || 'Untitled Note'
    note.set('title', String(title).slice(0, 255))
    app.save(note)
  }
}, () => {
  // Preserve titles that users wrote after this migration.
})
