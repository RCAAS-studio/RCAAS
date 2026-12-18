# RCAAS local implementation and release report

17 December 2026. Work continued from the dirty main checkout at eb3129a. The production database, bucket, hosts, tasks, configuration and GeoNova were outside the test boundary.

## Implementation checklist

- [x] Phase 0. Recover work, inspect repository and documentation, and establish local baseline.
- [x] Phase 1. Fence database writes, exercise loss and competing instances, fix the return-to-files baseline, and prepare Windows cutover.
- [x] Phase 2. Verify storage layout and authorization, add migration integrity checks, and exercise resumable background uploads locally.
- [x] Phase 3. Improve visitor marker layout, retain authoring coordinates and tools, and verify portal warnings and editor behavior.
- [x] Phase 4. Clear stale input, tighten scene load cleanup, report measured loading progress, and verify viewer regressions.
- [x] Phase 5. Add a 360 photo as a new project's first space and make existing-project photo uploads recoverable.
- [x] Phase 6. Store binary track previews separately, verify snapshots and gallery grouping, and remove the remaining Claude counter from Studio.
- [x] Phase 7. Verify audits and service behavior, fix backup snapshot consistency, and restore into a new database.
- [x] Phase 8. Run isolated API, database, upload, publishing, frontend and browser checks.
- [ ] Release acceptance. Approve and perform the production checklist in [the Windows runbook](../../deploy/DOCUMENTS.md).
- [ ] Provider and device acceptance. Verify real proxy behavior, designated R2 storage, offsite backup, and physical mobile or VR where required.

## Recovered implementation and baseline

The handoff already contained a dual file/PostgreSQL document adapter, additive app schema, transactional publish and delete operations, import and export, backup scripts, fixtures and a PostgreSQL CI matrix. Account storage used the existing pg adapter. The inherited dependency updates were retained. File-mode baseline passed 238 server tests with 13 PostgreSQL skips. Frontend baseline passed 118 tests.

Existing functionality verified through the regression suites includes per-person authentication, staff and project boundaries, reset links against a fake mail transport, host routing, project-prefixed assets, private drafts, range responses, asynchronous validation/finalization, gallery grouping, immutable snapshots, existing-project panoramas, hotspot authoring commands, and viewer movement and context-loss recovery.

## Changes by phase

| Phase | Changes and affected files |
| --- | --- |
| 0 | Read the handoff, architecture, deployment and previous upload findings. Preserved the inherited checkout. |
| 1 | server/src/db.js, docStore.js and index.js bind document writes to the PostgreSQL session that holds the advisory lock. Lock loss exits the API and releases its listener. Files and export cannot race a database-backed API. server/scripts/documents-data.js and migrate-documents.js carry disk-only records before releasing ownership, and use the verified export as the new import baseline. Migration reports the effective import's ownership, portal, and asset references. server/src/store.js rejects new assignments to missing projects and retains existing legacy assignments. server/test/documents-postgres.test.js covers the important transitions. |
| 2 | server/src/storage-s3.js and server/scripts/push-assets.js verify copied objects and refuse conflicting destination keys even if another writer wins a race. server/scripts/storage-inventory.js reports missing assets and optionally missing file paths. src/lib/api.ts, src/features/studio/upload.ts and Uploader.tsx pause and resume client transfers and recover the original asset after an interrupted finalize poll. server/test/fakeS3.js, storage-s3.test.js and test/upload-resume.test.mjs exercise these paths. |
| 3 | src/features/hotspots/HotspotMarkers.tsx, hotspotLayout.ts, hotspotProjector.ts and hotspots.css avoid overlapping visitor tap targets and scale down distant markers. Projection uses scene identity and metric distance. Colliding markers favor focus or hover, then distance. Existing coordinates, selection, editing, placement, media and undo remain in the existing authoring pipeline. test/client.test.mjs checks target separation. |
| 4 | src/features/scene/App.tsx, useSceneManager.ts, useLccWalker.ts, renderLoop.tsx and panoModel.ts clear stale input, abort superseded panorama requests, and stop the idle timer while hidden. src/features/tour/Viewer.tsx, src/@types/app.types.ts and src/lib/i18n.ts show real byte progress and distinguish panorama decoding. Existing automatic quality tiers, manual override and LCC variants remain available. |
| 5 | src/features/studio/NewProjectDialog.tsx, editor.css and PanoPhotoUploader.tsx use the existing upload pipeline for a 360 photo as a new project's first space and allow pausing existing-project photo batches. src/features/scene/sceneDoc.ts initializes new photo spaces at their center. server/test/api.test.js exercises held validation and storage under the new project on local disk and fake S3. |
| 6 | server/src/routes/scenes.js, src/lib/api.ts, src/features/studio/draftActions.ts, editor/SceneTree.tsx and src/features/scene/sceneDoc.ts upload preview images separately and save storage references while retaining legacy image endpoints. The binary remains private until its referencing version is published. src/features/studio/StorageDialog.tsx removes the Studio Claude counter. The visitor concierge and historical budget records remain available to their existing server callers. |
| 7 | deploy/backup-database.mjs exports one snapshot for the dump and row counts. deploy/Restore-Database.ps1 verifies exact counts and hashes. deploy/Backend-Task.ps1 and Set-BackendEnv.ps1 prepare direct Node task ownership, port verification and idempotent settings. deploy/DOCUMENTS.md and README.md describe staging, offsite copies, backup coverage and approval checkpoints. |
| 8 | playwright.config.ts and scripts/browser-test-server.mjs support an isolated loopback test port. test/browser/fixtures/StudioFixture.tsx and studio.spec.ts cover the new panorama project flow. File and PostgreSQL API tests also cover preview permissions and gallery URLs. |

## Migration, backups and R2

A dedicated PostgreSQL session owns the advisory lock and executes document mutations. The read pool remains available for ordinary reads. Loss of ownership stops the process. Task Scheduler can start a fresh process after the database permits it. The importer retains PostgreSQL account rows by default. The schema enforces keys, supported key shapes and immutable snapshot updates. Project, booking and history relationships that intentionally tolerate legacy or deleted parents remain soft.

The rollback export verifies all document contents, carries attachments, staged upload bytes with ownership, and legacy user files, then records the released directory. The four production accounts continue to use DATABASE_URL during rollback. A subsequent import compares against the verified export baseline so file-mode edits after rollback can be applied. Assets remain at their configured ASSET_DIR or in R2.

Import and export still keep canonical document text in memory. Scans are excluded from parsing and copy through streams. Peak memory on a 4 GB-equivalent deployment was not measured. The runbook has a production-size rehearsal gate. The daily backup includes complete PostgreSQL data and eligible persistent files, including attachments. It excludes local asset binaries and both sides of an unfinished upload. Preserve those through separate asset backups and a cold DATA_DIR capture. The database snapshot and a live filesystem archive occur at separate points in time.

The independent local and remote inventories use the existing catalogue and key rules. A rerun of the copy verifies the already copied keys and can resume after an interruption. Objects with an opaque ETag are compared by streaming SHA-256. The existing backup mirror still uses byte counts to skip matching copies. Verify its retained assets independently for a recovery drill. Copying and validation should run before switching the driver. [Cloudflare R2 conditional writes](https://developers.cloudflare.com/r2/api/s3/conditional-operations/)

The prior 163 MB review identified synchronous finalization as the likely issue on the older deployment. The local drill used a synthetic 163 MiB indexed package and reproduced resume after a duplicate offset before background finalization. The browser continues to send 8 MiB chunks. Direct-to-R2 multipart was evaluated and deferred. It would reduce the bytes relayed through the VPS but requires tested part signing and CORS, upload ownership and expiry, and validation before objects can become live. The current chunked path stays below the published Cloudflare request-body limits. [Cloudflare request limits](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/4xx-client-error/error-413/) · [R2 multipart uploads](https://developers.cloudflare.com/r2/objects/upload-objects/) · [R2 browser CORS](https://developers.cloudflare.com/r2/buckets/cors/)

## Verification

| Check | Result |
| --- | --- |
| Frontend Node tests | 120 passed. These include client upload recovery, marker layout, host rules, draft handling and deployment fixtures. |
| File-mode server with local disk and fake S3 | 240 passed, 13 PostgreSQL tests skipped. |
| PostgreSQL 18.6 server with local disk and fake S3 | 252 passed, 1 file-only test skipped. Each database test suite used a fresh database. |
| Live PostgreSQL restart drill | A disposable production-mode API under a restricted owner role exited after a real fast restart of PostgreSQL 18.6. A fresh API then started and accepted password login. The suite separately terminated just the lock session while read connections still worked. |
| Production startup and large transfer | Production mode issued a Secure/HttpOnly cookie, refused shared login, and completed the synthetic 163 MiB transfer after a resume check. |
| Backup and restore | PostgreSQL 18.7 CLI tools dumped PostgreSQL 18.6. The Windows scripts restored a new database and matched all 15 table counts, archive hashes, the attachment payload, the account identity and hash, project ownership, and working password login. [PostgreSQL synchronized dump snapshots](https://www.postgresql.org/docs/18/app-pgdump.html) |
| Windows task and environment | A uniquely named disposable Task Scheduler task configured and started a direct Node process. Stop released the application PID and test port. A second settings run produced an identical file hash. [Microsoft Task Scheduler cmdlets](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/set-scheduledtask?view=windowsserver2025-ps) |
| Chrome desktop and phone emulation | 49 passed, 1 desktop touch case skipped. The final matrix included two passes of the new panorama project dialog. |
| TypeScript, lint, production build | TypeScript and build passed. ESLint reported six existing warnings and zero errors. |
| npm audit | Zero advisories reported for the root and server packages. |

## Remaining release gates

- Obtain production approval for the code release, external data copy, restore rehearsal, separate database and optional R2 cutovers, and daily backup setup. [Exact PowerShell commands and acceptance checklist](../../deploy/DOCUMENTS.md)
- Check the real four account IDs and roles, reset delivery, host-only sessions and menus through IIS/Cloudflare, and verify the effective client IP chain used for rate limits. Production credentials and host settings were outside scope.
- Run project and asset reconciliation against the approved storage. Verify Basera Boutique Hotel, Chilancho Stupa and each customer tour against its actual assets. No local fixture can establish the current state of tours.rcaas.tech.
- Rehearse real R2 and off-machine recovery. Live provider timings, proxy request behavior, and mobile/VR performance require their own acceptance. Browser tests here used Chrome with desktop and phone emulation.
- New preview uploads accept JPEG, PNG and WebP up to 512 KiB each. An oversized legacy preview may need to be retaken before editing and saving that draft. Published legacy URLs continue to serve their original media. Deploy the backend before the frontend so the new raw upload endpoint is available.
- An overlapping visitor marker may only appear after the camera moves enough to separate it from its neighbor. Studio keeps its editable markers visible. Panorama decode can still temporarily hold a full-resolution source image on some devices.
