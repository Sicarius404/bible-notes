// No REST access: only authenticated note routes query the receipt table.
exports.hasNoteCreationReceipt = (app, collection, owner, id) => {
    const result = new DynamicModel({ found: 0 })
    app.db().newQuery(`SELECT EXISTS (
        SELECT 1 FROM offline_note_creation_receipts
        WHERE collection_name = {:collection} AND owner_id = {:owner} AND note_id = {:id}
    ) AS found`).bind({ collection, owner, id }).one(result)
    return result.found === 1
}
