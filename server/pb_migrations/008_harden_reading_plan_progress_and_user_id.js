// PocketBase Migration 008: harden reading-plan progress ownership and make
// `user_id` immutable on update.
//
// 1. The original unique index was global over (plan_id, day_number), so one
//    user could create a progress row that blocked another user's row for the
//    same plan/day. Scope it per user instead.
//
// 2. The API `updateRule` is evaluated against the PRE-update record, so by
//    itself it cannot stop a client from submitting a different `user_id` and
//    transferring a record. Reject any change to `user_id` at the rule level.
//    (The JS hook in server/hooks/main.pb.js is a second line of defence.)

const USER_SCOPED_COLLECTIONS = [
  "bible_notes",
  "small_group_notes",
  "sermons",
  "reading_plans",
  "reading_plan_progress",
  "revelations",
]

const OLD_INDEX = "idx_reading_progress_plan_day"
const NEW_INDEX = "idx_reading_progress_user_plan_day"
const USER_ID_CHANGED_GUARD = " && (@request.body.user_id:isset = false || @request.body.user_id:changed = false)"

migrate((app) => {
  // 1. Per-user progress uniqueness.
  const progress = app.findCollectionByNameOrId("reading_plan_progress")
  try {
    progress.removeIndex(OLD_INDEX)
  } catch (err) {
    console.log(`[008] ${OLD_INDEX} not present, skipping:`, err)
  }
  progress.addIndex(NEW_INDEX, true, "user_id, plan_id, day_number", "")
  app.save(progress)

  // 2. Disallow changing user_id on update.
  for (const name of USER_SCOPED_COLLECTIONS) {
    const collection = app.findCollectionByNameOrId(name)
    if (collection.updateRule && !collection.updateRule.includes(":changed")) {
      collection.updateRule = collection.updateRule + USER_ID_CHANGED_GUARD
      app.save(collection)
    }
  }
}, (app) => {
  // Down: restore the original global index and drop the user_id guard.
  const progress = app.findCollectionByNameOrId("reading_plan_progress")
  try {
    progress.removeIndex(NEW_INDEX)
  } catch (err) {
    console.log(`[008] ${NEW_INDEX} not present, skipping:`, err)
  }
  progress.addIndex(OLD_INDEX, true, "plan_id, day_number", "")
  app.save(progress)

  for (const name of USER_SCOPED_COLLECTIONS) {
    const collection = app.findCollectionByNameOrId(name)
    if (collection.updateRule) {
      collection.updateRule = collection.updateRule
        .split(USER_ID_CHANGED_GUARD)
        .join("")
      app.save(collection)
    }
  }
})
