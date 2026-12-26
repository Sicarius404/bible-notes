# Bible Notes Staging Testing Findings (`gemini-findings.md`)

Date: 2026-12-22
Branch: `fix/bib-1-sync-remediation`

This document records all 8 issues reported during staging testing (`bible-dev.zonit.co.za`), the root causes found in the codebase, the fixes implemented, and the automated verification results.

> **Note on screenshots:** No screenshot images were attached to the prompt or present in the workspace. Issue 5 was directly reproducible from the Sermon card CSS positioning. For Issue 4, concrete text-overflow and sticky-header overlap hazards were hardened across Sermons and the editor; please share the screenshot if a specific screen or element still overlaps.

---

## Summary of Issues & Fixes

### 1. Local draft saves triggered too frequently while typing (requested: 5s idle)

- **Reported:** Creating a sermon and typing immediately showed local-device saving and appeared to save on every character; should only save after 5 seconds without typing.
- **Root cause:**
  - `CollectionEditor` debounced local draft writes at `350ms`.
  - When `queued && navigator.onLine`, `CollectionEditor` bypassed the debounce completely and flushed a draft write to IndexedDB on every single keystroke (to guard against `formKey` remounting when an acknowledgement arrived).
  - `BibleNoteForm` also used a `350ms` draft autosave debounce.
- **Fix:**
  - Used `createDraftScheduler` with `LOCAL_DRAFT_SAVE_DELAY_MS = 5_000` (5 seconds after the last keystroke) in `apps/web/src/components/forms/collection-editor.tsx` and reused `LOCAL_DRAFT_SAVE_DELAY_MS` in `apps/web/src/components/forms/bible-note-form.tsx`.
  - Removed the per-keystroke immediate flush when `queued && navigator.onLine`. Instead, `CollectionEditor` locks `formKey` while there is pending unsaved typing and tracks the latest confirmed base in `latestBaseRef`, flushing only after 5s of inactivity, on explicit Save, or on `pagehide` / `visibilitychange` (hidden) / `online` / unmount.
  - Shows a subtle `"Unsaved changes (auto-saves after 5s idle)"` indicator while waiting for the 5-second timer, and `"Draft on device"` once written.
- **Files:** `apps/web/src/lib/draft-scheduler.ts`, `apps/web/src/lib/draft-scheduler.test.ts`, `apps/web/src/components/forms/collection-editor.tsx`, `apps/web/src/components/forms/bible-note-form.tsx`.

---

### 2. Sermons disappeared when turning on airplane mode

- **Reported:** While editing a sermon and turning on airplane mode, the sermons disappeared.
- **Root cause:**
  - In `useCollectionList`, when `local.data.library` was `null` (initial full library download hadn't finished, failed, or was interrupted), turning offline dropped `remote.data` and returned `undefined`, hiding every sermon.
  - Items returned by online `listSermons` queries were never cached into IndexedDB `records`.
  - Full library downloads (`pb.collection(collection).getFullList` and `downloadBibleNotes`) had no request timeout, so a slow/stalled connection could keep `library` empty indefinitely.
- **Fix:**
  - Added `mergeCachedRecords` and `resolveCollectionList` in `apps/web/src/lib/offline-collections.ts`.
  - `useCollectionList` now opportunistically caches fetched remote list items into `records` (without marking `library` as complete, preserving the ADR invariant that readiness requires a full download) and falls back to `library ?? remote.items ?? cachedRecords` when offline.
  - Added bounded `20s` timeouts to collection and Bible Note full downloads so stalled requests fail cleanly instead of hanging forever.
- **Files:** `apps/web/src/lib/offline-collections.ts`, `apps/web/src/lib/offline-collections.test.ts`, `apps/web/src/hooks/use-offline-collection.ts`, `apps/web/src/hooks/use-bible-note-library.ts`.

---

### 3. Sync seemed to be stuck

- **Reported:** Syncing appeared stuck.
- **Root cause:**
  - Multiple sync/download requests relied on `AbortSignal.timeout?.(...)`, which is `undefined` on older mobile Safari/WebView environments. Without a fallback timeout, a stalled request hangs indefinitely and keeps `scheduleSync`'s in-flight lock active for that queue forever.
  - `prepareNoteShells` awaited `navigator.serviceWorker.ready` with no timeout.
  - `scheduleSync` only listened to `focus` and its interval timer (not `online` or a manual trigger).
  - Non-conflict 4xx/network/5xx errors could also crash inside `error.response` destructuring if `error.response` was undefined, exiting the sync loop silently.
- **Fix:**
  - Added `withTimeout` in `apps/web/src/lib/request-timeout.ts` and replaced `AbortSignal.timeout?.(...)` calls across `use-offline-collection.ts`, `use-bible-note-edits.ts`, `bible-note-sync-provider.tsx`, `use-bible-note-library.ts`, and `bible-note-shell.ts`.
  - Added a 10s guard around `navigator.serviceWorker.ready` in `prepareNoteShells`.
  - Updated `scheduleSync` to listen for `online` and a shared `SYNC_NOW_EVENT` (`wakeSyncQueues()`).
  - Guarded `error.response ?? {}` in sync error handlers.
- **Files:** `apps/web/src/lib/request-timeout.ts`, `apps/web/src/lib/sync-scheduler.ts`, `apps/web/src/lib/sync-scheduler.test.ts`, `apps/web/src/lib/bible-note-shell.ts`, `apps/web/src/hooks/use-offline-collection.ts`, `apps/web/src/hooks/use-bible-note-edits.ts`, `apps/web/src/components/providers/bible-note-sync-provider.tsx`.

---

### 4. Text overlapping / going over (screenshot not attached)

- **Reported:** Text goes over the content/UI in the attached image.
- **Root cause (inspected from code — screenshot was missing):**
  - `SermonEditor` sticky header used `top-[calc(env(safe-area-inset-top)+4.5rem)]`, leaving a gap under the mobile header where scrolled text could show through; `RichTextEditor` sticky toolbar offset was `8.8125rem` without `overflow-x-clip`.
  - Sermon card text (`pastor`, `campus`, preview) and `CollectionDetail` header/metadata lacked `min-w-0` / `break-words`.
  - `.rich-content` lacked `overflow-wrap: anywhere` and responsive sizing for `img` / `pre`.
- **Fix:**
  - Aligned `SermonEditor` sticky bar to `top-[calc(env(safe-area-inset-top)+4.25rem)]` and `RichTextEditor` focused sticky toolbar to `top-[calc(env(safe-area-inset-top)+8.5rem)]` with `overflow-x-clip`.
  - Added `min-w-0`, `overflow-hidden`/`overflow-x-clip`, and `break-words` to sermon cards, conflict panels, and `CollectionDetail`.
  - Updated `.rich-content` in `apps/web/src/app/globals.css` with `overflow-wrap: anywhere`, responsive images, and horizontal scrolling for `<pre>`.
  - Please attach the screenshot if the reported overlap occurs on a different view.
- **Files:** `apps/web/src/components/forms/sermon-editor.tsx`, `apps/web/src/components/content/rich-text-editor.tsx`, `apps/web/src/components/forms/collection-detail.tsx`, `apps/web/src/app/(app)/sermons/page.tsx`, `apps/web/src/app/globals.css`.

---

### 5. "Morning" and "Evening" badge rendered under the Delete button

- **Reported:** The Morning and Evening text sat under the delete button and looked broken.
- **Root cause:** In `apps/web/src/app/(app)/sermons/page.tsx`, the delete `<Button>` used `absolute top-2 right-2 z-10`, directly overlapping the top-right `Badge` (`Morning` / `Evening` / `Special`) on mobile and on desktop hover.
- **Fix:** Removed absolute positioning on the delete button and switched the sermon card to a side-by-side flex layout: `<Link>` occupies `flex-1 min-w-0 p-4` and the delete button sits in its own non-overlapping right action column (`shrink-0 flex items-start p-2 pl-0`).
- **Files:** `apps/web/src/app/(app)/sermons/page.tsx`.

---

### 6. Sermons search, filtering, and New Sermon area was cluttered

- **Reported:** Sermons search, filtering, and New Sermon controls felt cluttered.
- **Root cause:**
  - Mobile crammed the heading, subtitle, search icon, filter icon, and `New Sermon` button into one row.
  - Desktop permanently rendered a tall two-row filter card with 7 controls and 2 redundant buttons (`Search` and `Clear`).
  - The offline status text appeared above the page heading.
- **Fix:**
  - Simplified the header row with `flex-wrap`, moving `Sync` and `New Sermon` neatly to the right.
  - Replaced the permanently-expanded filter wall with a single clean search bar (with inline clear button) and a **Filters** toggle button (with active-filter count badge) that expands/collapses the secondary filters (`Pastor`, `Campus`, `Service Type`, `From`, `To`) on desktop and opens the `FilterSheet` (now including `Service Type`) on mobile.
  - Moved the compact offline/sync status bar beneath the filter controls.
  - Also fixed online `listSermons` search in `packages/pocketbase-client/src/sermons.ts` to search `title`, `content`, `pastor`, and `campus` (previously only `content`), matching offline search.
- **Files:** `apps/web/src/app/(app)/sermons/page.tsx`, `packages/pocketbase-client/src/sermons.ts`.

---

### 7. Syncing of sermons appeared to do nothing

- **Reported:** Syncing sermons did nothing.
- **Root cause:**
  - `useCollectionDownloads().download()` and `useBibleNoteLibrary().fetchLibrary()` checked `currentLibraryDownloadAccess() !== access`. When the user was in normal (`any`) mode (`access === 'automatic'`), calling `downloadNow()` passed `'manual'`, so the download immediately aborted itself and did nothing.
  - `Settings` only showed the refresh/download button when `policy.access === 'manual'`.
  - There was no manual `Sync` button on the Sermons page, no visible per-collection syncing indicator, no surfaced sync error / rejection reason, and no `Queued`/`Draft`/`Needs attention` badges on sermon list cards.
- **Fix:**
  - Allowed explicit user-initiated refreshes (`access: 'explicit'`) to run whenever online and signed in without self-aborting against `'automatic'`.
  - Added a tiny external store `apps/web/src/lib/sync-status.ts` tracking `syncing`, `lastError`, and `lastSyncedAt` per collection.
  - Added `rejectedReason` on `CollectionWork` and surfaced sync errors / rejection details + a `Sync now` button inside `CollectionWorkStatus`.
  - Added a `Sync` button on `/sermons`, a `Sync & refresh library` button in `/settings` (outside `wait-for-wifi`), queued count / error text, and per-card `Queued` / `Draft` / `Needs attention` badges.
  - Invalidated `[collection]` queries (used by Home page recent lists) alongside `['collection-list', account, collection]` after a successful sync.
- **Files:** `apps/web/src/lib/sync-status.ts`, `apps/web/src/hooks/use-offline-collection.ts`, `apps/web/src/hooks/use-bible-note-library.ts`, `apps/web/src/components/forms/collection-editor.tsx`, `apps/web/src/app/(app)/sermons/page.tsx`, `apps/web/src/app/(app)/settings/page.tsx`.

---

### 8. Added Hard Reset to refresh everything completely from online

- **Reported:** Requested a hard reset that refreshes everything completely from online to recover from buggy cached/local state.
- **Fix:**
  - Added `clearAccountOfflineData(account)` in `apps/web/src/lib/offline-bible-note-storage.ts` to atomically delete the signed-in account's keys from all four IndexedDB stores (`bible-note-creation`, `bible-note-library`, `bible-note-edits`, and all four `offline-collections` entries) without affecting other accounts or blocking on other open tabs.
  - Added `resetOfflineCaches(account)` in `apps/web/src/lib/hard-reset.ts` to clear IndexedDB for the account, delete Cache Storage entries, and check service worker registrations for updates.
  - Added a **Hard Reset (Refresh from Online)** card in `apps/web/src/app/(app)/settings/page.tsx` with a confirmation dialog warning that unsynced local drafts and queued saves will be discarded while keeping the user signed in, followed by `queryClient.clear()` and `window.location.reload()`. Disabled while offline or signed out.
- **Files:** `apps/web/src/lib/offline-bible-note-storage.ts`, `apps/web/src/lib/hard-reset.ts`, `apps/web/src/app/(app)/settings/page.tsx`.

---

## Verification Results

All automated checks run directly in the local environment (note: `pnpm` could not fetch `pnpm@11.24.0` without network access, so Node and local workspace binaries were invoked directly):

- **Web unit tests** (`node --test "apps/web/src/**/*.test.ts"`): **64 passed, 0 failed** (including new tests for `draft-scheduler`, `mergeCachedRecords` / `resolveCollectionList`, and `wakeSyncQueues` / `online` triggers).
- **TypeScript type checks** (`tsc --noEmit` for `apps/web` and `packages/pocketbase-client`): **0 errors**.
- **ESLint** (`eslint apps/web/src`): **0 errors** (5 pre-existing warnings).
- **Playwright E2E (`apps/web/e2e/offline-bible-note.spec.ts`):** Updated draft-autosave assertions to reflect the new 5-second idle delay (not yet re-run in this offline sandbox without an isolated PocketBase server/build).

## Follow-up Checks Recommended on Staging

1. Deploy this candidate to `bible-dev.zonit.co.za` (confirming both web and PocketBase containers are updated).
2. Retest all 8 scenarios on mobile/PWA:
   - Typing a sermon draft triggers no save until 5s after stopping.
   - Turning on airplane mode while browsing/editing sermons keeps them visible.
   - Creating/editing a sermon syncs cleanly (or shows a clear error + working `Sync now`).
   - Confirm `Morning`/`Evening` badge never overlaps the delete button on mobile and desktop.
   - Confirm the new compact Sermons search + collapsible filter bar feels clean.
   - Run **Hard Reset & Refresh** in Settings while online and confirm clean reload from server.
3. Share the screenshot for Issue 4 if any text overlap remains.
