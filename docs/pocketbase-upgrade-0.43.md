# PocketBase 0.37.2 to 0.43.3

The development, local Compose, Coolify staging, and production Compose setups now use the same PocketBase pin. The [official 0.43.3 ZIPs](https://pocketbase.io/docs/going-to-production/) are checked against SHA-256 values pinned from the [upstream manifest](https://ganigeorgiev.com/meta/pocketbase/pocketbase/download/v0.43.3/checksums.txt) before a binary is installed. Linux amd64 and arm64 are supported by the image; the host installer also supports macOS on Intel and Apple Silicon. The JavaScript SDK has a separate version, 0.29.0.

The [PocketBase changelog](https://ganigeorgiev.com/pocketbase/pocketbase/files/CHANGELOG.md) covers the new release. PocketBase runs its own SQLite migrations as well as the app's existing JavaScript migrations on startup. Version 0.42+ rejects stale or revoked auth headers even on public routes, so sign-in, signup and password reset use a clean session. If a previously saved session is rejected, sign in again using the same account. Do not clear site data to reauthenticate; that can erase unsynced notes.

## Rehearse before rollout

1. Record the current server and web versions. Disable automatic rollout if it would run before the backup and rehearsal. Verify the old PocketBase image or binary is still available.
2. Use the [backup runbook](pocketbase-backups.md) to create and validate a native backup. Save it off-host. Before the final switch, stop the exact service, prevent automatic restarts and retain a protected offline copy of its complete pre-upgrade data directory. Preserve mounted uploads separately if necessary.
3. Restore to a separate, stopped PocketBase instance and upgrade that copy first. Verify existing accounts, record counts, permissions, health, native backup/restore and the offline save/conflict flow. Confirm the Docker image on the deployment architecture before deploying. Test staging before production.
4. Deploy the new web and PocketBase builds together so returning users can reauthenticate. Verify health and real sign-in, then test a synthetic sermon offline and sync it. Retain the pre-upgrade backup until the new version has been verified.

For an existing local development database, `scripts/setup.sh` intentionally does not replace the old binary without a backup rehearsal. After your local service is stopped and the backup has been verified, run `./server/download-pocketbase.sh ./server`, then run `./scripts/setup.sh`.

## If rollback is needed

Do not start 0.37.2 on a data directory that 0.43.3 has migrated. Stop the service, preserve the upgraded copy and any newer writes, and restore the exact **pre-upgrade** snapshot to a different directory before starting the old binary. Assess how to recover changes made after the cutover before directing users back. The snapshot must already support migration 014 and the guarded offline save endpoints if IndexedDB v5 has reached users. Keep a compatible web build; see the [offline upgrade notes](bible-notes-offline-upgrade.md).

## Run the isolated regression

Supply local executable binaries of the exact versions. No credentials or live URLs are needed. It creates loopback-only PocketBase processes and disposable databases containing synthetic records, verifies the five collections, receipt triggers and retry behavior, backs up and restores both versions, and opens the old backup with the original binary:

```sh
PB_UPGRADE_FROM=/path/to/pocketbase-0.37.2 \
PB_UPGRADE_TO=/path/to/pocketbase-0.43.3 \
node --test server/tests/pocketbase-upgrade.test.mjs
```
