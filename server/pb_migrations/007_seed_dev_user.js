// Migration 007: Seed a predictable development test user (opt-in).
//
// Creates a `developer@test.com` account so local development and testing have a
// known sign-in without creating one by hand in the PocketBase admin UI.
//
// SAFETY: this migration is DISABLED unless BOTH of the following are set for the
// pocketbase service:
//
//   DEV_SEED_ENABLED=true
//   DEV_SEED_PASSWORD=<a non-empty password>
//
// There is intentionally NO default password, so this migration can never create
// a well-known credential in a production environment by accident.

migrate((app) => {
  if ($os.getenv("DEV_SEED_ENABLED") !== "true") {
    console.log("[seed] DEV_SEED_ENABLED != 'true'; skipping dev user seed.")
    return
  }

  const password = $os.getenv("DEV_SEED_PASSWORD")
  if (!password) {
    console.log("[seed] DEV_SEED_PASSWORD is not set; skipping dev user seed.")
    return
  }

  const email = "developer@test.com"

  const existing = app.findRecordsByFilter(
    "users",
    "email = 'developer@test.com'",
    "",
    1,
    0
  )
  if (existing.length > 0) {
    console.log(`[seed] dev user ${email} already exists, skipping.`)
    return
  }

  const collection = app.findCollectionByNameOrId("users")

  const record = new Record(collection, {
    email,
    emailVisibility: false,
    verified: true,
    name: "Developer",
  })
  record.setPassword(password)
  app.save(record)

  console.log(`[seed] created dev user ${email}`)
}, (app) => {
  // Down: intentional no-op. We don't delete the seeded user on rollback to
  // avoid destroying any data that may have been created under this account.
})
