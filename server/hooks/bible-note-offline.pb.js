// Check and save in the same transaction so a queued edit cannot overwrite a
// newer revision between the check and the write.
routerAdd("PATCH", "/api/bible-notes/{id}/offline-save", (e) => {
    const { base, values } = e.requestInfo().body
    const isNote = (note) => note && typeof note.title === "string" &&
        typeof note.content === "string" && typeof note.date === "string" &&
        Array.isArray(note.verse_refs) && note.verse_refs.every((ref) => typeof ref === "string")
    if (!isNote(base) || typeof base.updated_at !== "string" || !isNote(values)) {
        throw new BadRequestError("Provide the base revision and the complete note values.")
    }
    const fieldsMatch = (record, candidate) =>
        record.getString("title") === candidate.title &&
        record.getString("date").slice(0, 10) === candidate.date.slice(0, 10) &&
        record.getString("content") === candidate.content &&
        JSON.stringify(JSON.parse(record.getString("verse_refs") || "[]")) === JSON.stringify(candidate.verse_refs)

    let result
    let status = 404
    $app.runInTransaction((txApp) => {
        let note
        try {
            note = txApp.findRecordById("bible_notes", e.request.pathValue("id"))
        } catch {
            return
        }
        if (note.getString("user_id") !== e.auth.id) return

        if (!fieldsMatch(note, values)) {
            if (note.getString("updated_at") !== base.updated_at || !fieldsMatch(note, base)) {
                status = 409
                return
            }
            note.set("title", values.title)
            note.set("date", values.date)
            note.set("content", values.content)
            note.set("verse_refs", values.verse_refs)
            txApp.save(note)
        }
        result = note.publicExport()
        status = 200
    })
    return e.json(status, result ?? { message: status === 409 ? "The server note changed." : "Note not found." })
}, $apis.requireAuth("users"))
