migrate((app) => {
    const collection = app.findCollectionByNameOrId("bible_notes")
    if (!collection.fields.getByName("offline_save_revision")) {
        collection.fields.add(new TextField({ name: "offline_save_revision", max: 64, hidden: true }))
        app.save(collection)
    }
}, () => {
    // Keep the last acknowledged offline submission available for retries.
})
