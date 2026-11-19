migrate((app) => {
  const users = app.findCollectionByNameOrId('users')
  const collection = new Collection({
    type: 'base', name: 'legacy_sermons',
    listRule: "@request.auth.id != '' && user_id = @request.auth.id",
    viewRule: "@request.auth.id != '' && user_id = @request.auth.id",
    createRule: "@request.auth.id != '' && @request.body.user_id = @request.auth.id",
    updateRule: "@request.auth.id != '' && user_id = @request.auth.id && (@request.body.user_id:isset = false || @request.body.user_id:changed = false)",
    deleteRule: "@request.auth.id != '' && user_id = @request.auth.id",
    fields: [
      { name: 'user_id', type: 'relation', required: true, maxSelect: 1, collectionId: users.id, cascadeDelete: true },
      { name: 'date', type: 'date', required: true },
      { name: 'title', type: 'text', required: true, max: 300 },
      { name: 'pastor', type: 'text', required: true, max: 200 },
      { name: 'campus', type: 'text', required: true, max: 200 },
      { name: 'service_type', type: 'select', required: true, maxSelect: 1, values: ['morning', 'evening', 'special', 'unknown'] },
      { name: 'content', type: 'text', required: true, max: 50000 },
      { name: 'source_id', type: 'text', max: 200 },
      { name: 'created_at', type: 'autodate', onCreate: true, onUpdate: false },
      { name: 'updated_at', type: 'autodate', onCreate: true, onUpdate: true },
    ],
    indexes: ["CREATE UNIQUE INDEX idx_legacy_source ON legacy_sermons (user_id, source_id) WHERE source_id != ''", 'CREATE INDEX idx_legacy_date ON legacy_sermons (user_id, date)'],
  })
  app.save(collection)
}, (app) => {
  throw new Error('Refusing to delete legacy sermons; back up and remove the collection manually if needed.')
})
