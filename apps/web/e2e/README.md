# Production PWA browser tests

Run PocketBase 0.37.2 from the repository root. Use a fresh temporary data directory.

```sh
TEST_DATA=$(mktemp -d)
pocketbase serve --http=127.0.0.1:8180 --dir="$TEST_DATA" \
  --hooksDir="$PWD/server/hooks" --migrationsDir="$PWD/server/pb_migrations"
```

Open another terminal with Node 24, the production Docker version, and run the build and browser test.

```sh
pnpm --filter @bible-notes/pocketbase-client build
export NEXT_PUBLIC_POCKETBASE_URL=http://127.0.0.1:8180
pnpm --filter @bible-notes/web build
pnpm --filter @bible-notes/web exec playwright install chromium
pnpm --filter @bible-notes/web test:e2e
```

Set `PLAYWRIGHT_CHANNEL=chrome` when running the test to use an installed Chrome. The workflow creates test users and notes in the temporary PocketBase database. Stop the test server when finished.
