// Checking the base and applying the submission in one transaction prevents
// concurrent clients from silently overwriting each other's edits.
routerAdd("POST", "/api/offline-notes/{collection}/{id}", (e) => {
    const collection = e.request.pathValue("collection")
    const id = e.request.pathValue("id")
    const fields = {
        sermons: ["title", "pastor", "campus", "service_type"],
        small_group_notes: ["topic", "attendees"],
        revelations: [],
        legacy_sermons: ["title", "pastor", "campus", "service_type"],
    }
    if (!Object.prototype.hasOwnProperty.call(fields, collection) || !/^[a-z0-9]{15}$/.test(id)) {
        throw new NotFoundError()
    }
    const names = ["date", "content", ...fields[collection]]
    const { base, values, revision, copyFrom } = e.requestInfo().body
    const complete = (candidate) => candidate && names.every((name) => typeof candidate[name] === "string")
    if (!complete(values) || (base !== null && (!complete(base) || base.id !== id || typeof base.updated_at !== "string")) ||
        typeof revision !== "string" || !/^[a-z0-9-]{1,64}$/.test(revision) ||
        (collection === "legacy_sermons" && base === null && !/^[a-z0-9]{15}$/.test(copyFrom || ""))) {
        throw new BadRequestError("Provide the base revision and the complete note values.")
    }
    const matches = (record, candidate, normalizeDate) => names.every((name) =>
        name === "date" && normalizeDate
            ? record.getString(name).slice(0, 10) === candidate[name].slice(0, 10)
            : record.getString(name) === candidate[name])

    const { hasNoteCreationReceipt } = require(__hooks + '/note-creation-receipts.js')
    let saved
    let changed
    let deleted = false
    $app.runInTransaction((txApp) => {
        const [existing] = txApp.findRecordsByFilter(collection, "id = {:id} && user_id = {:owner}",
            "", 1, 0, { id, owner: e.auth.id })
        if (existing && existing.getString("offline_save_revision") === revision && matches(existing, values, true)) {
            saved = existing.publicExport()
            return
        }
        if (existing && (!base || existing.getString("updated_at") !== base.updated_at || !matches(existing, base, false))) {
            changed = existing.publicExport()
            return
        }
        if (!existing) {
            deleted = hasNoteCreationReceipt(txApp, collection, e.auth.id, id)
            if (deleted || base) return
        }
        const note = existing || new Record(txApp.findCollectionByNameOrId(collection))
        if (!existing) {
            note.set("id", id)
            note.set("user_id", e.auth.id)
        }
        for (const name of names) note.set(name, values[name])
        note.set("offline_save_revision", revision)
        txApp.save(note)
        saved = note.publicExport()
    })
    if (saved) return e.json(200, saved)
    if (changed) return e.json(409, { code: "offline_note_changed", data: { note: changed } })
    if (deleted) return e.json(404, { code: "offline_note_deleted" })
    // A validated edit can predate the receipt migration. Let clients
    // preserve it without claiming a deletion or exposing any other owner.
    return e.json(404, { code: "offline_note_missing", message: "The original note is unavailable." })
}, $apis.requireAuth("users"))

onRecordCreateRequest((e) => {
    e.record.set("offline_save_revision", "")
    e.next()
}, "sermons", "small_group_notes", "revelations", "legacy_sermons")

onRecordUpdateRequest((e) => {
    e.record.set("offline_save_revision", "")
    e.next()
}, "sermons", "small_group_notes", "revelations", "legacy_sermons")
