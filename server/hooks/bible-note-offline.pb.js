// Web clients use a guarded create so a retry after deletion is a conflict,
// not a new write. The receipt itself is written by the insert trigger, inside
// the same transaction, even for creates from older clients.
routerAdd("POST", "/api/bible-notes/{id}/offline-create", (e) => {
    const id = e.request.pathValue("id")
    if (!/^[a-z0-9]{15}$/.test(id)) throw new NotFoundError()
    const { values, revision } = e.requestInfo().body
    if (!values || typeof values.title !== "string" || typeof values.date !== "string" ||
        typeof values.content !== "string" || !Array.isArray(values.verse_refs) ||
        values.verse_refs.some((ref) => typeof ref !== "string") ||
        typeof revision !== "string" || !/^[a-z0-9-]{1,64}$/.test(revision)) {
        throw new BadRequestError("Provide a submission revision and the complete note values.")
    }

    const { hasNoteCreationReceipt } = require(__hooks + '/note-creation-receipts.js')
    let saved
    let changed
    let deleted = false
    $app.runInTransaction((txApp) => {
        const owner = e.auth.id
        const [existing] = txApp.findRecordsByFilter("bible_notes", "id = {:id} && user_id = {:owner}",
            "", 1, 0, { id, owner })
        if (existing) {
            if (existing.getString("offline_save_revision") === revision &&
                existing.getString("title") === values.title &&
                existing.getString("date").slice(0, 10) === values.date.slice(0, 10) &&
                existing.getString("content") === values.content &&
                JSON.stringify(JSON.parse(existing.getString("verse_refs") || "[]")) === JSON.stringify(values.verse_refs)) {
                saved = existing.publicExport()
            } else {
                changed = existing.publicExport()
            }
            return
        }
        deleted = hasNoteCreationReceipt(txApp, "bible_notes", owner, id)
        if (deleted) return

        const note = new Record(txApp.findCollectionByNameOrId("bible_notes"))
        note.set("id", id)
        note.set("user_id", owner)
        note.set("title", values.title)
        note.set("date", values.date)
        note.set("content", values.content)
        note.set("verse_refs", values.verse_refs)
        note.set("offline_save_revision", revision)
        txApp.save(note)
        saved = note.publicExport()
    })
    if (saved) return e.json(200, saved)
    if (changed) return e.json(409, {
        code: "bible_note_changed",
        message: "The server note changed.",
        data: { note: changed },
    })
    return e.json(404, { code: "bible_note_deleted", message: "Note not found." })
}, $apis.requireAuth("users"))

// Check and save in the same transaction so a queued edit cannot overwrite a
// newer revision between the check and the write.
routerAdd("PATCH", "/api/bible-notes/{id}/offline-save", (e) => {
    const { base, values, revision } = e.requestInfo().body
    const isNote = (note) => note && typeof note.title === "string" &&
        typeof note.content === "string" && typeof note.date === "string" &&
        Array.isArray(note.verse_refs) && note.verse_refs.every((ref) => typeof ref === "string")
    if (!isNote(base) || typeof base.updated_at !== "string" || !isNote(values) ||
        (revision !== undefined && (typeof revision !== "string" || !/^[a-z0-9-]{1,64}$/.test(revision)))) {
        throw new BadRequestError("Provide the base revision and the complete note values.")
    }
    const fieldsMatch = (record, candidate) =>
        record.getString("title") === candidate.title &&
        record.getString("date").slice(0, 10) === candidate.date.slice(0, 10) &&
        record.getString("content") === candidate.content &&
        JSON.stringify(JSON.parse(record.getString("verse_refs") || "[]")) === JSON.stringify(candidate.verse_refs)

    const { hasNoteCreationReceipt } = require(__hooks + '/note-creation-receipts.js')
    let saved
    let changed
    let deleted = false
    $app.runInTransaction((txApp) => {
        const [note] = txApp.findRecordsByFilter("bible_notes", "id = {:id} && user_id = {:owner}",
            "", 1, 0, { id: e.request.pathValue("id"), owner: e.auth.id })
        if (!note) {
            deleted = hasNoteCreationReceipt(txApp, "bible_notes", e.auth.id, e.request.pathValue("id"))
            return
        }

        // A retry can confirm its own write even if the response was lost.
        // Requests from older app shells may omit the submission revision.
        if ((!revision || note.getString("offline_save_revision") === revision) && fieldsMatch(note, values)) {
            saved = note.publicExport()
            return
        }

        if (note.getString("updated_at") !== base.updated_at ||
            note.getString("date") !== base.date || !fieldsMatch(note, base)) {
            changed = note.publicExport()
            return
        }
        note.set("title", values.title)
        note.set("date", values.date)
        note.set("content", values.content)
        note.set("verse_refs", values.verse_refs)
        note.set("offline_save_revision", revision || "")
        txApp.save(note)
        saved = note.publicExport()
    })
    if (saved) return e.json(200, saved)
    if (changed) {
        return e.json(409, {
            code: "bible_note_changed",
            message: "The server note changed.",
            data: { note: changed },
        })
    }
    if (deleted) return e.json(404, { code: "bible_note_deleted", message: "Note not found." })
    // This can be an old queued edit from before receipts existed. The
    // authenticated result is intentionally identical to an unowned record.
    return e.json(404, { code: "bible_note_missing", message: "The original note is unavailable." })
}, $apis.requireAuth("users"))

// Ordinary writes invalidate offline acknowledgements. Only the guarded
// route records a submission revision.
onRecordCreateRequest((e) => {
    e.record.set("offline_save_revision", "")
    e.next()
}, "bible_notes")

onRecordUpdateRequest((e) => {
    e.record.set("offline_save_revision", "")
    e.next()
}, "bible_notes")
