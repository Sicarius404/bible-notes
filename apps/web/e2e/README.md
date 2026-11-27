# Production PWA browser tests

From the repository root, build the pinned PocketBase image and start an isolated test container. Providing a temporary superuser skips PocketBase's browser installer.

```sh
docker build -f server/Dockerfile.pocketbase -t bible-notes-e2e server
PB_ADMIN_PASSWORD="$(openssl rand -hex 24)" docker run --rm -d \
  --name bible-notes-e2e --publish 127.0.0.1:8180:8090 --tmpfs /pb_data \
  --env PB_ADMIN_EMAIL=fixture-admin@example.com --env PB_ADMIN_PASSWORD bible-notes-e2e
```

Open another terminal with Node 24, the production Docker version, and run the build and browser test.

```sh
pnpm --filter @bible-notes/pocketbase-client build
export NEXT_PUBLIC_POCKETBASE_URL=http://127.0.0.1:8180
pnpm --filter @bible-notes/web build
pnpm --filter @bible-notes/web exec playwright install chromium --only-shell
pnpm --filter @bible-notes/web test:e2e
```

Playwright uses bundled headless Chromium by default. The workflow creates test users and notes in temporary container storage. Run `docker stop bible-notes-e2e` when finished.

## BIB-17 installed PWA release evidence

Automated results on 2026-11-27 with the production web build, headless Chromium, and PocketBase in OrbStack:

- 16 Playwright scenarios passed, covering offline launch, every note area, conflict resolution, retries, account isolation, and library download preferences.
- 39 web unit tests passed.
- Type checks passed in all four packages. Web and mobile lint passed with existing warnings. The production web build passed.


Use a production build on an HTTPS test origin and a PocketBase test account. Seed records in Bible Notes, Sermons, Small Groups, Revelations, and Legacy Sermons. Leave at least one record in each area unopened on each device.

| Installation | Device, OS, and browser version | Result |
| --- | --- | --- |
| iOS Home Screen PWA | Pending | Pending physical-device verification |
| Android installed PWA | Pending | Pending physical-device verification |

Complete the following on both installations and record the device, build commit, date, and any failures.

1. Sign in and confirm Settings reports all five libraries available offline. Test automatic downloads on the default preference. Switch to Wi-Fi only, then verify the app either waits for Wi-Fi or requires **Download now** when the browser cannot identify the connection.
2. Enable airplane mode, fully close the app, and relaunch it from the home screen. Browse each area and open an unopened note, including an imported Legacy Sermon.
3. Create a Bible Note, Sermon, Small Group Note, and Revelation. Edit a downloaded note in each area, including an imported Legacy Sermon. Close and relaunch with unsaved changes and again after selecting Save. Verify all values recover. Check the draft, queued, synced, and needs-attention states against what the app stores.
4. Interrupt a create response after PocketBase commits it. Reconnect and verify the server has one record with the submitted values. Type a newer draft without saving and confirm it remains on the device.
5. From a second session, edit or delete a record with a queued save. Verify the two versions in the conflict view, both version choices, and both deletion choices on separate records.
6. Sign out offline and confirm the first account’s library and work are hidden. Reconnect and sign in with a different account. Verify isolation, then return to the first account and confirm its local draft and queued save are recovered.
7. Confirm lint, type checks, web tests, and the production web build before opening the release pull request.
