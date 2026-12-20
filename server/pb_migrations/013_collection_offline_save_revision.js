migrate((app) => {
    for (const name of ["sermons", "small_group_notes", "revelations", "legacy_sermons"]) {
        const collection = app.findCollectionByNameOrId(name)
        collection.fields.add(new TextField({ name: "offline_save_revision", max: 64, hidden: true }))
        app.save(collection)
    }
}, () => {
    // Preserve the last acknowledged offline submission for retries.
})
