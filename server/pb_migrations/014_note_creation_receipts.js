// A durable, content-free receipt for every materialized note ID. An older
// app can still create through PocketBase's ordinary record endpoint; the
// triggers write the receipt in that same SQL statement and reject ID reuse
// after deletion. A re-created note must always get a new ID.
migrate((app) => {
    const db = app.db()
    db.newQuery(`CREATE TABLE offline_note_creation_receipts (
        collection_name TEXT NOT NULL,
        owner_id TEXT NOT NULL,
        note_id TEXT NOT NULL,
        PRIMARY KEY (collection_name, owner_id, note_id)
    ) WITHOUT ROWID`).execute()

    for (const name of ["bible_notes", "sermons", "small_group_notes", "revelations", "legacy_sermons"]) {
        // Names come exclusively from the migration's fixed collection list.
        db.newQuery(`INSERT INTO offline_note_creation_receipts (collection_name, owner_id, note_id)
            SELECT '${name}', user_id, id FROM "${name}" WHERE user_id != ''`).execute()
        db.newQuery(`CREATE TRIGGER "${name}_reject_reused_offline_note_id" BEFORE INSERT ON "${name}"
            WHEN EXISTS (
                SELECT 1 FROM offline_note_creation_receipts
                WHERE collection_name = '${name}' AND owner_id = NEW.user_id AND note_id = NEW.id
            )
            BEGIN
                SELECT RAISE(ABORT, 'A deleted note ID cannot be reused');
            END`).execute()
        db.newQuery(`CREATE TRIGGER "${name}_record_offline_note_creation" AFTER INSERT ON "${name}"
            WHEN NEW.user_id != ''
            BEGIN
                INSERT INTO offline_note_creation_receipts (collection_name, owner_id, note_id)
                VALUES ('${name}', NEW.user_id, NEW.id);
            END`).execute()
    }

    db.newQuery(`CREATE INDEX offline_note_creation_receipts_owner_idx
        ON offline_note_creation_receipts (owner_id)`).execute()
    db.newQuery(`CREATE TRIGGER users_forget_offline_note_creations AFTER DELETE ON users
        BEGIN
            DELETE FROM offline_note_creation_receipts WHERE owner_id = OLD.id;
        END`).execute()
}, () => {
    // Don't erase deletion evidence on a rollback: older clients also need it.
    throw new Error("Refusing to remove offline note creation receipts automatically.")
})
