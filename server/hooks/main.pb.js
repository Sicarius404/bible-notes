// PocketBase JS hooks — enforce record ownership.
//
// - On create: force `user_id` from the authenticated user (never trust the
//   client). For `reading_plan_progress`, also verify the referenced plan
//   belongs to that user, since relation fields do not enforce view access.
// - On update: `user_id` is immutable. The collection `updateRule` is evaluated
//   against the PRE-update record, so it cannot catch a submitted `user_id`
//   change by itself; restore the persisted value here. Migration 008 also adds
//   an `@request.body.user_id:changed` guard as a first line of defence.
//
// NOTE: hook handler bodies must be self-contained. The PocketBase JSVM does
// not reliably preserve closure over loop variables, so the handlers below only
// reference their `e` argument and JSVM globals ($app, BadRequestError, ...).

const USER_SCOPED_COLLECTIONS = [
    "bible_notes",
    "small_group_notes",
    "sermons",
    "legacy_sermons",
    "reading_plans",
    "reading_plan_progress",
    "revelations",
]

for (const collectionName of USER_SCOPED_COLLECTIONS) {
    onRecordCreateRequest(function(e) {
        if (e.hasSuperuserAuth()) {
            return e.next()
        }
        if (e.auth) {
            e.record.set("user_id", e.auth.id)
        }
        e.next()
    }, collectionName)

    onRecordUpdateRequest(function(e) {
        if (e.hasSuperuserAuth()) {
            return e.next()
        }

        // user_id must not change on update.
        const original = e.record.original()
        const originalUserId = original ? original.get("user_id") : null
        if (originalUserId && e.record.get("user_id") !== originalUserId) {
            e.record.set("user_id", originalUserId)
        }

        e.next()
    }, collectionName)
}

// ── Reading-plan progress ownership ─────────────────────────────────────────
// Relation fields do not enforce view access, so a user could otherwise create
// or repoint a progress row at someone else's plan. These handlers are inline
// and collection-specific so they do not depend on loop-scoped variables.

onRecordCreateRequest(function(e) {
    if (e.hasSuperuserAuth() || !e.auth) {
        return e.next()
    }

    const planId = e.record.get("plan_id")
    if (planId) {
        let plan
        try {
            plan = $app.findRecordById("reading_plans", planId)
        } catch {
            throw new BadRequestError("Unknown reading plan.")
        }
        if (!plan || plan.get("user_id") !== e.auth.id) {
            throw new ForbiddenError(
                "You can only track progress for your own reading plans."
            )
        }
    }

    e.next()
}, "reading_plan_progress")

onRecordUpdateRequest(function(e) {
    if (e.hasSuperuserAuth() || !e.auth) {
        return e.next()
    }

    const planId = e.record.get("plan_id")
    if (planId) {
        let plan
        try {
            plan = $app.findRecordById("reading_plans", planId)
        } catch {
            throw new BadRequestError("Unknown reading plan.")
        }
        if (!plan || plan.get("user_id") !== e.auth.id) {
            throw new ForbiddenError(
                "You can only track progress for your own reading plans."
            )
        }
    }

    e.next()
}, "reading_plan_progress")
