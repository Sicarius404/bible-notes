// Allow databases that skipped migration 007 to opt in to the dev user later.
migrate((app) => {
  const password = $os.getenv("DEV_SEED_PASSWORD")
  if ($os.getenv("DEV_SEED_ENABLED") !== "true" || !password) {
    console.log("[seed] dev user seed is disabled or has no password; skipping.")
    return
  }

  const existing = app.findRecordsByFilter(
    "users",
    "email = 'developer@test.com'",
    "",
    1,
    0
  )
  if (existing.length > 0) {
    console.log("[seed] dev user developer@test.com already exists; skipping.")
    return
  }

  const collection = app.findCollectionByNameOrId("users")
  const record = new Record(collection, {
    email: "developer@test.com",
    emailVisibility: false,
    verified: true,
    name: "Developer",
  })
  record.setPassword(password)
  app.save(record)
  console.log("[seed] created dev user developer@test.com")
}, () => {
  // Preserve the account and its data if migrations are rolled back.
})
