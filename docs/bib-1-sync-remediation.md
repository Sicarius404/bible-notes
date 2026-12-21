# BIB-1 offline sync remediation plan

**Status — Items 1–6 passed local automated checks. Installed-device verification is pending.** This plan covers the implementation since `197799f` through `d164205` and the local web fixes reviewed alongside it. The checkboxes below track work still to do.

[Orbit BIB-1](https://orbit.zonit.co.za/tasks/01a1ed9c-cc50-719f-8939-ca60b63a85eb?workspace=01a1e9e8-077e-713f-b242-0776f3d08126) · [Offline library decision](adr/0001-offline-note-library.md) · [Glossary](../GLOSSARY.md) · [Release checks](#7-verify-the-release-candidate)

## Work order and review coverage

The two reviews reported ten findings. Three appeared in both reviews, leaving seven distinct items. Start with the three risks to saved work. Fix the loading hang independently. Consolidate scheduling once the regression tests protect the current behavior.

| Done | Item | Priority | Standards finding | Spec finding |
| --- | --- | --- | --- | --- |
| [x] | 1. Preserve a second Save during replacement | High | 1 | 1 |
| [x] | 2. Recover a create that changed before retry | High | 2 | 2 |
| [x] | 3. Keep confirmed notes visible after refresh | High | 3 | 3 |
| [x] | 4. Open queued work while the network stalls | Medium | — | 4 |
| [x] | 5. Share retry scheduling | Maintainability | 4 | — |
| [x] | 6. Clarify queue names | Maintainability | 5 | — |
| [ ] | 7. Verify the installed PWA on both platforms | Release gate | — | 5 |

For each bug, first add a failing test that controls the order of events. Use the [browser suite](../apps/web/e2e/offline-bible-note.spec.ts) for visible behavior and final PocketBase records. Use unit tests for exact queue transitions. A successful request alone does not prove the right revision survived.

## 1. Preserve a second Save during replacement

**Reproduced in the state transition.** After a remote deletion, the user chooses **Save as a new note** for version A. While confirmation is pending, they save B. Another tab opens the replacement and drafts C. [confirmBibleNoteEdit](../apps/web/src/lib/bible-note-conflict.ts#L74) builds a queued save for B, then discards it when the replacement already has local work.

**Change.** In the [IndexedDB acknowledgement transaction](../apps/web/src/lib/offline-bible-note-storage.ts), read both records and confirm only the matching revision of A. Move B to the replacement ID against the confirmed base. Preserve C and its original base. If the destination already has its own queued save, retain both submissions durably and present a choice before overwriting either. Keep the original note linked to its replacement. Publish the updated state only after the transaction commits.

**Acceptance tests**

- [x] Add A/B/C cases to [the conflict tests](../apps/web/src/lib/bible-note-conflict.test.ts) with an empty destination, a destination draft and a destination queued save. Replaying A’s acknowledgement changes nothing.
- [x] In two tabs sharing one account, delay A’s response after commit, save B and draft C. Release A and restart. Exactly one replacement exists. B reaches the server once or remains actionable if there is a conflict. C remains a local draft.
- [x] Repeat with another queued save at the destination. Both submissions remain recoverable until the user chooses. A stale choice cannot overwrite a newer revision.

## 2. Recover a create that changed before retry

**Failure.** PocketBase accepts a new Bible Note, the response is lost and another device edits it. A retry finds the same ID with different values. [The create helper](../apps/web/src/lib/offline-bible-note-sync.ts#L60) returns only `needsAttention`. [The provider](../apps/web/src/components/providers/bible-note-sync-provider.tsx#L102) stops retrying and [the editor](../apps/web/src/app/(app)/bible-notes/new/page.tsx#L46) blocks Save without a way to resolve the mismatch.

**Change.** Return the fetched record with the mismatch result. Persist the reviewed server revision, the latest explicit submission and any newer local draft together. Reuse the existing [conflict choices](../apps/web/src/lib/bible-note-conflict.ts) from the new-note screen or transfer the work atomically to the existing editor. Keep the original ID for an edit. Keep transient failures queued. Offer deletion choices only when deletion is established.

**Acceptance tests**

- [x] Drop the create response, edit the server record, retry and reopen. **Needs attention** shows both versions. Test **Keep server** and **Keep local** separately. Neither choice creates a duplicate or uploads a later draft.
- [x] Edit the server version again during review. Keeping local requires fresh review. A matching retry still confirms exactly one note without a prompt.
- [x] Verify confirmed deletion offers **Save as a new note** and **Keep deletion**. A timeout or expired session must never be treated as a deletion.

## 3. Keep confirmed notes visible after refresh

**Failure.** A reconnect starts a download before a queued create commits. The acknowledgement adds the new note locally. The older response then [replaces the library](../apps/web/src/hooks/use-offline-collection.ts#L81) with only the IDs it contains. Confirmed saves have no [recovery link](../apps/web/src/lib/offline-collections.ts#L118).

**Change.** Generalize [the Bible Notes merge](../apps/web/src/lib/offline-bible-note-library.ts) for records with an ID and update timestamp. Capture each account and collection’s starting snapshot before requesting data. Merge the response against the current snapshot inside the write transaction. Preserve records added or changed during the request, prefer newer versions and remove unchanged records omitted by a complete refresh. Leave drafts and queued saves intact. Discard stale responses after account changes or cancellation.

**Acceptance tests**

- [x] Hold a download response, confirm a create, then release the older response. Go offline and reopen. The record appears exactly once in browse and search and opens with the confirmed values.
- [x] Cover Sermons, Small Groups, Revelations and a replacement of a deleted Legacy Sermon. Keep the Bible Notes regression test.
- [x] Verify a genuine server deletion disappears after a subsequent complete refresh. Any outstanding local work remains reachable. A cancelled or partial download cannot remove records.

## 4. Open queued work while the network stalls

**Failure.** A locally created note has no server base. When the device reports online, [useCollectionRecord](../apps/web/src/hooks/use-offline-collection.ts#L196) can keep [the detail screen](../apps/web/src/components/forms/collection-detail.tsx#L49) loading until PocketBase responds. The page cache timeout does not cover this data request.

**Change.** Once local storage resolves, render the local draft or latest queued save immediately. Preserve a null base for an unconfirmed create. Continue the detail request in the background with a bounded timeout. A late response must leave active typing intact. Show an actionable retry when neither local nor remote data is available.

**Acceptance tests**

- [x] Create offline, close, reconnect and hold the detail request and save response open. Assert the editor is visible and editable before releasing either request.
- [x] Type another draft, release the responses in both orders and reopen. The server has only the submitted version and the editor restores the later draft.
- [x] Repeat with no local copy. A stalled request ends in a visible retry action.

## 5. Share retry scheduling

[The Bible Note edit loop](../apps/web/src/hooks/use-bible-note-edits.ts#L129) and [the collection loop](../apps/web/src/hooks/use-offline-collection.ts#L283) independently decide when to run, retry and stop. [New Bible Notes](../apps/web/src/components/providers/bible-note-sync-provider.tsx) also schedule retries.

**Change.** Extract a shared scheduler for pending revisions, wake-ups on Save, reconnect, focus and session resume, and timer cleanup. Keep create reconciliation, guarded writes and conflict handling in their existing handlers. Scope each run to the account and queue. If work arrives during a run, schedule another pass immediately after it finishes. Recheck the session before sending. Preserve server-side idempotency across tabs.

- [x] Use controlled timers and deferred responses to verify overlapping triggers cause one active run per queue in a tab. A second Save during a run proceeds without waiting for the next timer.
- [x] Verify transient failures retry, conflicts pause, and sign-out or expiry stops writes. Only the original account can resume them. Wi-Fi-only library settings never block Save.
- [x] Measure storage writes during retries. Completed entries cause no writes. Confirming a save does not trigger a full library download. Preserve the existing typing-burst test and measure typing while a save is pending.

## 6. Clarify queue names

**Change.** Replace [`next.next = entry`](../apps/web/src/hooks/use-offline-collection.ts#L228) with names that distinguish the updated work record from the next submission. Use `updatedWork` and `nextSubmission` locally. Keep the persisted `next` field compatible with existing installations.

- [x] Load an existing IndexedDB record containing `queued`, `next` and `draft`. Confirm the first revision, sync the next one and reopen. The draft survives and the device requires no storage reset.

## 7. Verify the release candidate

### Local verification on 2026-12-21

The web changes committed as `4588446` were tested locally with Node 26.15.1 before commit. The production web build used isolated PocketBase at `http://127.0.0.1:8180`. Staging and installed-device verification remain open.

- Lint reported 5 web warnings and 31 mobile warnings with zero errors. Type checks and the production build passed.
- All 53 web tests, 5 PocketBase handler tests and 30 headless Chrome scenarios passed.
- The delayed refresh test recorded six IndexedDB writes for four confirmations and one follow-up save, including marking the follow-up attempted. Retrying the lost Sermon response added no writes. The four completed downloads added four writes.
- A normal typing burst wrote one draft after the pause. While a Small Group save was pending online, 15 keystrokes wrote 15 drafts to protect typing across an acknowledgement that remounts the editor.

### Review follow-up

The follow-up on `e9aa5b8` covers typing during sync conflict review, competing queued saves from multiple tabs, confirmations during the first offline library download and bounded detail requests. The app reports the library ready only after a complete download. The navigation cache remains part of the fix because an installed PWA must reach the editor before it can display local work.

The uncommitted working tree based on `e9aa5b8` passed type checks, the production web build, 59 web tests, 5 PocketBase handler tests and 34 headless Chrome scenarios against isolated local PocketBase. Lint reported 5 web warnings and 31 mobile warnings with no errors. Staging and installed-device checks remain open for the release candidate.

### Candidate checks

Run from the repository root. Use the [isolated PocketBase and production PWA setup](../apps/web/e2e/README.md#production-pwa-browser-tests) for the browser suite. Set the local backend URL before building. Never point automated fixtures at production.

```sh
pnpm lint
pnpm type-check
pnpm --filter @bible-notes/web test
node --test server/tests/offline-save.test.mjs
pnpm build:web
pnpm --filter @bible-notes/web test:e2e
```

- [x] Record the candidate commit and check results. Include the new regression tests for items 1–6.
- [ ] Merge fixes into `dev` and confirm [staging](https://bible-dev.zonit.co.za) serves the same candidate. Use synthetic notes and a test account.
- [ ] Run the [installed-device checklist and additional recovery checks](../apps/web/e2e/README.md#installed-device-checks) on both platforms. Include a cold offline launch, interrupted Save, a later unsaved draft, cross-device conflicts, account switching, session expiry and Wi-Fi controls.
- [ ] Repeat the delayed refresh and stalled detail scenarios on both installations. Record expected and observed results, device, OS, browser, date, commit and any failures in the linked checklist. Keep a failed or untested scenario open.

| Required evidence | Status |
| --- | --- |
| Candidate automated checks, including new regressions | Passed locally on `4588446` |
| iOS Home Screen PWA | Pending |
| Android installed PWA | Pending |

Open the `dev` to `master` release PR only after the automated checks and both installed-device runs pass for the candidate. If a fix changes the candidate, rerun the affected checks and update the evidence.
