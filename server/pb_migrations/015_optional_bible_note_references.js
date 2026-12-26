// PocketBase treats an empty JSON array as missing on required fields.
// The offline endpoints still validate that references are an array of strings.
migrate((app) => {
  const notes = app.findCollectionByNameOrId('bible_notes')
  notes.fields.getByName('verse_refs').required = false
  app.save(notes)
}, (app) => {
  const notes = app.findCollectionByNameOrId('bible_notes')
  notes.fields.getByName('verse_refs').required = true
  app.save(notes)
})
