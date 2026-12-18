# RCAAS advanced refinement — 18 December 2026

**Branch:** `feature/studio-experience-refinement`

The work continues the interrupted uncommitted Studio refinement. The existing changes and the earlier [Studio refinement report](STUDIO_EXPERIENCE_REFINEMENT_2026-12-18.md) are retained. No commit, push, merge, release or deployment has been performed. Verification uses this workstation, disposable API data, local disk, fake S3 and an isolated PostgreSQL cluster. No production database, R2 bucket, IIS instance, VPS, customer data or GeoNova resource was used or modified.

## 1. Recovered implementation and verification

| Area | Implementation and verification |
| --- | --- |
| Independent project cover | The project owner can choose an uploaded JPEG/PNG/WebP, a space's picture or the automatic live picture, with a focal position for card and banner cropping. The public gallery and project hub resolve the cover against published spaces. A stored cover is private until referenced by a project with a published space. `PUT /api/properties/:id/cover` is an explicit project-level save. Once the project is live, a saved cover change is immediately public. Desktop and emulated-phone component tests upload a synthetic image and verify the saved focal coordinates. |
| Independent space thumbnail | A thumbnail may be captured from the current camera, uploaded, chosen from a track or reset to automatic. `SceneDoc.thumb` uses an authenticated asset path and participates in scene history and publish versions. Tests establish that the live thumbnail stays unchanged during draft edits, a private thumbnail cannot be read anonymously, publishing switches to it, and resetting to automatic takes effect only on the next publish. The browser picker test captures an independent picture, resets it and verifies the track picture and project cover are unaffected. |
| Timeline | `TrackTimeline`, `trackPath`, the camera director and editor API provide playback, pause, scrubbing, keyframe insertion/reordering/deletion and pace/length controls. Browser tests exercise edits and undo/redo. Tests cover repeated and single-keyframe tracks, finite camera poses and keyboard isolation. During the resumed browser run, floating-point easing overshoot near `1` exposed an invalid Three.js spline lookup. The eased fraction is now clamped and the endpoint regression is covered. |
| Multi-select | Modifier selection, group inspector, shared edits, duplication and guarded deletion use the real scene store and grouped undo/redo. Browser tests verify the selected group, preservation of hotspot payloads and one undo step for a batch operation. |
| Desktop-first editor | Below 1024 CSS px the editor offers the desktop guidance and published/preview paths without mounting the Gaussian Splat renderer. Browser tests check the restriction. Project management, client-site editor and visitor tours remain responsive. |
| Walk collision | The inherited `groundPush` change removes the horizontal component of a walkable ground correction while preserving wall pushes. The independent browser sweep found that fast frames could produce corrections smaller than 1 mm and intermittently leave the walker ungrounded. Small upward walkable contacts now count as support, with a repeated grounded-state assertion. Synthetic browser tests drive the real walker on stationary slabs, tilted planes, stairs, ramps, walls, a narrow passage and scene changes. Every collision case was rerun after the correction. |

The first independent frontend run reproduced 127 passing tests. The first backend run found two instances of an outdated branding response-contract assertion (file and fake S3). The new `cover` field is now asserted explicitly. Public theme resolution additionally refuses to expose the ID of a selected unpublished space. The updated image and authorization tests run against both document stores and both storage drivers.

## 2. Phase E — Public experience

### Tour loading and enquiries

- The initial start gate and subsequent loading veil sit below the enquiry button, backdrop and sheet. Mobile reserves a strip for the enquiry button and lets the gate content scroll on short screens. The no-WebGL fallback uses the same gate layering.
- The independent space picture is shown during loading behind the existing veil. When the room is ready, the picture fades and releases hit-testing. The visitor can retry a failed scan, choose another space where available, or enquire. The loading progress reflects the scan state.
- Added a browser fixture that mounts the actual `Viewer` and `EnquiryPanel` with a synthetic picture and controlled renderer state. It checks loading at 42%, missing and failed scans, form validation, preserved fields, closing by button and backdrop, successful mocked submission, scene-transition loading, and normal movement controls after readiness. Both desktop and emulated phone projects run the regression.
- A second regression checks that the website's embedded tour preview exposes the form with submission disabled and sends neither enquiries nor visit/intent metrics. This preview mode keeps the published scene data and uses the site's draft booking availability where available. Live tour routes retain their ordinary behavior.

### Projects Showcase and marketing

- `/t` retains the existing RCAAS dark palette, featured project, image-led cards, project/space routes and metadata. Added search by project title, type, description and space title, with clear result counts, an empty search state, and a distinction between an unavailable gallery API and a genuinely empty gallery. Pending spaces and projects remain non-interactive.
- `/work` retains the verified portfolio, categories and case-story destinations. Filters expose their selected state and result count. Case-story links are tappable, keyboard-accessible and base-path aware. The interactive preview has dialog semantics, focus restoration, Escape and a visible close control at narrow/short viewports. Its presentation identifies the preview without promising that each case has a published live scan. No new claims or case studies were introduced.
- Reviewed source placeholders. The source still contains 45 `[[TBI` and 21 `[[TBC` occurrences across 20 files, including placeholder-handling code and conditional fallbacks. Outstanding factual decisions include draft legal/privacy wording, processor/location and retention details, response commitments, permissions and unsupported deliverable/claim details. Existing verified contact data, content, brand, routes, metadata, structured data and publication holds remain. The production placeholder gate scans 52 pages, of which 40 are indexable, and finds no unresolved placeholders on indexable pages. Owner/legal decisions remain in the existing register and draft content.

## 3. Phase F — Client operations

| Finding | Change |
| --- | --- |
| Preview opened even after the save failed | Preview saves the current draft first and closes its temporary tab if the save is rejected. The editor keeps the unsaved words and shows the failure. Manual save, publish and scheduled publication remain revision-checked. |
| Upload callbacks could overwrite edits made while a photo was in flight | Image selection validates JPEG/PNG/WebP and the existing 25 MB limit. Uploading is visible in the status bar. The editor's controls and publication actions wait for the upload; list additions use functional updates and count as draft edits. Multi-photo upload retains prior selections. |
| Choosing the heading font from a website draft changed the shared brand immediately | Websites now have an optional draft heading-font choice. Older sites inherit their project font exactly as before. The project theme remains editable from project branding, and selecting a font in the website editor reaches the published website only on Publish. The server uses the existing font allowlist and both client website pages share the same font resolution. |
| Preview of an event booking used a date input without the draft availability | Added authenticated `/api/sites/:id/preview/events/availability`, paralleling table and room previews. The preview calendar uses the draft halls and the venue clock against existing reservations; submissions wait for publication. Unavailable calendars show a retry rather than allowing an unchecked request. |
| The website preview's embedded tour could create live requests | Explicit `preview=site` on the embed, enforced in the viewer and its external booking card, enquiry and booking forms. The AI concierge and visitor metrics are off in this mode. Studio tour preview also disables actual enquiry submission. |
| Duplicate submission could consume another free table or room | Browser booking POSTs include a random per-page submission ID. The server hashes it together with the route and submitted fields, then checks inside the existing per-project reservation queue before allocation. An identical retry returns an explicit already-received conflict. A genuinely new booking can proceed. The fingerprint is excluded from the staff response, and successful booking UIs require a confirmed record ID. |
| Rapid table date switches could show the last response to arrive | Table form/card availability reads use a request generation, display the pending check and disable submission for stale availability. Failed reads clear the stale selection and offer a retry. |
| Booking time zone and management feedback | Event time-zone editing was added alongside table/room settings, invalid active booking zones block a draft save, scheduled publishing displays the editor's local time zone, and the reservation inbox receives venue dates by time zone. The inbox classifies requests by their own table outlet, room, event or hotspot configuration; shows data in venue time; offers search, refresh and inline status feedback. Long values wrap on small screens. |
| Booking ownership and privacy | Existing owner/member/staff project checks remain. Session-protected API responses, the session endpoint, reservation inbox and private assets use private, no-store caching. The inbox clears records when a subsequent authenticated fetch returns an authorization failure, and ignores stale polling responses. Anonymous availability contains counts and times, without guest identity or attachment keys. |

No reservation, published website or existing image was migrated or deleted. New optional document fields work with legacy file documents and PostgreSQL JSON documents. Website publication changes and slot allocation remain within the existing serialized write paths. Browser tests use synthetic guests and mock API responses, while API integration tests verify actual draft/public records, staff access, attachment protection, duplicate submissions and publication behavior using disposable storage.

## 4. Phase G — verification record

The test results below represent actual independent runs. The browser projects use installed Chrome desktop and iPhone 13 emulation in Chromium; they are not physical phone or VR tests. The isolated browser server serves synthetic project and client-site data, and the renderer fixtures use synthetic collision geometry rather than actual scan meshes.

| Check | Result |
| --- | --- |
| Initial frontend suite | 127 passed, 0 failed. |
| Final frontend suite | 127 passed, 0 failed, 0 skipped. |
| File-mode backend, local disk and fake S3 | 259 collected, 246 passed, 0 failed, 13 database/driver-specific skips. Includes cover and space-picture publication/privacy, upload authorization, booking ownership, duplicate room retry and event preview tests. |
| PostgreSQL document store, local disk and fake S3 | 259 collected, 258 passed, 0 failed, 1 expected local-driver skip for the cloud-only assertion. The same assertion runs in the fake S3 suite. Includes migration, transaction and account tests. Ran PostgreSQL 16.16 in a fresh password-authenticated cluster on loopback; every suite created/dropped its own test database. |
| TypeScript | `npx.cmd tsc --noEmit` passed. |
| Lint | 0 errors, 6 existing warnings (image optimization and one hook dependency). |
| Production build | `npm.cmd run build` passed with the repository's existing Google Fonts and local API target. Native exit code 0 confirmed. 58 static-generation entries, 40 indexable of 52 checked pages, no unresolved indexable placeholders. |
| Initial full browser sweep | 144 collected, 142 reported passed (including two expected steep-slope failures), 1 desktop touch-only skip, 1 temporary cold-load website preview test timeout. |
| Focused browser rerun | 14 passed, including the failed-preview/save/publish workflow, image upload, synthetic public event submission, reservation inbox, showcase search, accessible marketing modal, loading and failure enquiries, and camera endpoint regression. |
| Release browser sweep | 148 collected, 145 reported passed (including two expected steep-slope failures), 1 desktop touch-only skip, 2 intermittent flat-ground assertions. The two failures prompted the grounded-contact correction. All marketing, public showcase, client website, reservation, Studio, enquiry and viewer tests passed in this sweep. |
| Final collision and imagery rerun | 46 reported passed, 0 unexpected failures, including all 44 desktop/phone collision cases (two expected steep-slope failures) and the two new independent image-picker checks. Both formerly failing flat-ground checks passed with twelve consecutive grounded samples. |
| Combined browser coverage | Across the full release sweep and the final affected-case rerun, 150 distinct project/test combinations were exercised, 147 passed normally, 2 have the documented expected steep-slope failure, and 1 was intentionally skipped. The last full sweep used the pre-grounded-contact correction build, and the subsequent rerun used the final changes. |

The steep-slope test deliberately records a known limitation. For a 60° synthetic ramp, the walker can climb upward when pressing into it, although it never penetrates the plane or jumps abruptly. The separate regression for standing still on a 55° plane confirms controlled slide. The expected-failure annotation was present in the recovered work. Changing the upward contact response without real stair scans risks breaking the verified 15 cm steps and was left for dedicated physics work.

### Commands and logs

All commands were run from the workspace. QA logs are in ignored `qa-bug-hunt/` storage, including `advanced-server-release.log`, `advanced-postgres-verified.log`, `advanced-client-complete.log`, `advanced-types-complete.log`, `advanced-lint-complete.log`, `advanced-build-verified-exit.log`, `advanced-browser-final.log`, `advanced-browser-recheck.log`, `advanced-browser-release.log` and `advanced-physics-imagery.log`. The last build output is in ignored `qa-bug-hunt/advanced-production-build-final/`.

```powershell
node --test test/*.test.mjs
npm.cmd test --prefix server
# Point API_TEST_DATABASE_URL to a disposable, loopback-only server with CREATEDB before running:
$env:API_TEST_DOCUMENT_STORE = 'postgres'
npm.cmd test --prefix server
Remove-Item Env:API_TEST_DOCUMENT_STORE
Remove-Item Env:API_TEST_DATABASE_URL
npx.cmd tsc --noEmit
npm.cmd run lint
npm.cmd run build
$env:PLAYWRIGHT_CHANNEL = 'chrome'
$env:RCAAS_CAPTURE_REFINEMENT = '1'
npx.cmd playwright test
```

The PostgreSQL run used the portable package `@embedded-postgres/windows-x64@16.16.0-beta.19` downloaded into ignored QA storage, `initdb` with SCRAM authentication, and `postgres.exe` listening on `127.0.0.1:55459`. It did not use any configured production database URL. The service was shut down after verification and its disposable test cluster, package and credential were removed. The service logs remain in QA storage.

### Synthetic before and after evidence

The following images are captured from the real viewer UI over a synthetic geometric cover. The before state reinstates the old gate stacking rule and full-height gate in the test, so these show the specific regression without modifying the recovered source or staging customer media. The after shots use the repaired layout. Next dev indicators are hidden for the capture.

| View | Before loading screen | After loading screen | After enquiry sheet |
| --- | --- | --- | --- |
| Desktop | [Before](screenshots/advanced-2026-12-18/before-enquiry-desktop.png) | [After](screenshots/advanced-2026-12-18/after-loading-desktop.png) | [Form](screenshots/advanced-2026-12-18/after-enquiry-desktop.png) |
| Emulated phone | [Before](screenshots/advanced-2026-12-18/before-enquiry-phone.png) | [After](screenshots/advanced-2026-12-18/after-loading-phone.png) | [Form](screenshots/advanced-2026-12-18/after-enquiry-phone.png) |

Existing photographs/screenshots in `screenshots/2026-12-18/` belong to the earlier refinement report and have been preserved.

## 5. Performance, privacy and remaining risk

- In the independent browser sweeps, the synthetic viewer measured approximately 181–182 frames/s active, 23–25 idle, and 181–183 walking on this workstation. These are render-loop pacing measurements of the desktop GPU with synthetic collision geometry. Complete production Gaussian Splats, physical phones, headsets and networks require their own measurements. The viewer keeps the expensive blur on fine-pointer screens and uses the existing idle rendering policy.
- Studio thumbnail uploads compress to at most 1280 px across and 500 KiB. Project covers compress to at most 2400 px across and 3.5 MB. Existing server size/type and owner checks remain in place. Client website images retain the existing 25 MB limit and derivative behavior. Draft images are fetched directly with the authenticated session instead of through an unauthenticated image optimizer.
- Public cover selection is explicit project metadata. Space pictures are immutable per published scene version, with legacy track fallback. Public image access is determined by the active reference graph; older assets are retained for rollback. Previously public media or a copied URL cannot be recalled from a visitor's own saved copy. Cache revalidation and the current public reference check still apply to new requests.
- Stored image authorization and booking ownership passed in both document-store configurations. The server validates image signatures, dimensions and limits using its existing parser; browser decoders validate chosen files. Production asset completeness and CDN invalidation were not measured.
- Duplicate booking protection covers identical retries from the same browser form/page. Capacity and ownership checks continue to handle competing requests. Scope is the application's existing single-API-instance reservation queue. It does not establish cross-device guest identity or a distributed booking engine. Existing external booking handoffs and actual email/SMS/WhatsApp delivery need release-environment checks.
- The reservation inbox uses the venue's current booking configuration for the calendar classification of older records that lack a stored time-zone identifier. Manual booking marks and legacy tour-hotspot date defaults should be checked in staging if a venue configures different time zones for its dining, stay or event services.
- The no-WebGL path uses the same CTA stacking. Physical iOS Safari, Android Chrome, low-end GPUs, real ramps/stairs and VR remain acceptance items. The synthetic collision tests found the known steep-climb limitation described above. A complete mobile Gaussian Splat editor remains outside the scope of the task.
- Unverified production links, stale/missing R2 objects, pending capture availability, content permissions, external delivery and legal draft decisions require operator/owner review.
- Browser fixture teardown on Windows previously left an isolated Next worker listening after test completion. The affected local test listeners were stopped; pre-existing QA copies were preserved. Browser tests use disposable fixture routes and mock APIs. The earlier report's critical real-scan workflows were not rerun in this continuation, because this verification used synthetic fixtures and did not access customer capture files.

## 6. Changed files and recommended commit groups

The groups below describe the working tree as a whole, including recovered uncommitted changes. Shared files such as `src/lib/api.ts`, `sceneDoc.ts`, `server/test/api.test.js`, `Viewer.tsx`, `editor.css` and `server/src/routes/sites.js` should be split at relevant hunks. No commit has been created.

1. **API compatibility and imagery** — `server/src/assetAccess.js`, `server/src/routes/properties.js`, `server/src/routes/scenes.js`, `server/src/store.js`, `src/@types/scene.types.ts`, `src/features/studio/CoverPicker.tsx`, `src/features/studio/editor/PictureSection.tsx`, `src/features/scene/sceneDoc.ts`, `src/features/studio/draftActions.ts`, `src/app/studio/page.tsx`, `src/app/studio/[property]/page.tsx`, `src/app/t/[property]/page.tsx`, `src/features/studio/home.css`, imagery hunks in `src/lib/api.ts`, `src/features/studio/history.ts`, `server/src/routes/sites.js`, `server/test/api.test.js`, `test/frontend-audit.test.mjs` and `test/studio-drafts.test.mjs`.
2. **Studio editor, timeline and grouped history** — `src/@types/app.types.ts`, `src/@types/viewpoint.types.ts`, `src/app/studio/[property]/edit/page.tsx`, `src/features/studio/EditorShell.tsx`, `ShortcutSheet.tsx`, `editor.css`, `editor/DraftControls.tsx`, `editor/EditorTopBar.tsx`, `editor/HotspotGroupInspector.tsx`, `editor/HotspotInspector.tsx`, `editor/SceneInspector.tsx`, `editor/SceneTree.tsx`, `editor/TrackInspector.tsx`, `editor/TrackTimeline.tsx`, `history.ts`, `src/features/hotspots/HotspotMarkers.tsx`, `hotspotLayout.ts`, `src/features/scene/cameraInput.ts`, `trackPath.ts`, `useCameraDirector.ts`, `App.tsx`, `viewpoints.ts`, `test/browser/fixtures/StudioFixture.tsx`, `test/browser/studio.spec.ts` and `test/track-timeline.test.mjs`.
3. **Walk collision and camera verification** — `src/features/scene/collision.ts`, `useLccWalker.ts`, `test/browser/fixtures/ViewerFixture.tsx`, `test/browser/walk-physics.spec.ts`, collision hunks in `test/client.test.mjs`, and guided-flight regression in `test/browser/viewer.spec.ts`.
4. **Public experience** — `src/app/t/page.tsx`, `src/app/t/tours.css`, `src/features/marketing/pages/WorkPage.tsx`, `src/features/tour/Viewer.tsx`, `viewer.css`, `src/features/enquiry/EnquiryPanel.tsx`, `src/lib/i18n.ts`, `test/browser/fixtures/TourGateFixture.tsx`, `test/browser/tour-loading.spec.ts`, plus the public showcase parts of `test/browser/public-client.spec.ts` and test server.
5. **Client-site drafts, branding, reservations and privacy** — `server/src/middleware/auth.js`, `server/src/routes/auth.js`, `server/src/routes/reservations.js`, `server/src/routes/sites.js`, `src/app/studio/[property]/site/page.tsx`, `site/site-editor.css`, `reservations/page.tsx`, `src/features/website/SiteView.tsx`, `src/app/tour/TourClient.tsx`, `src/features/booking/BookingCard.tsx`, `EventBooking.tsx`, `HotspotBookCard.tsx`, `RoomBooking.tsx`, `RoomCard.tsx`, `TableBooking.tsx`, `TableCard.tsx`, `WaitlistForm.tsx`, `src/lib/stats.ts`, `src/lib/api.ts`, preview-related viewer, app and enquiry hunks, API tests and `test/browser/fixtures/client-site.json`, `test/browser/public-client.spec.ts`, `scripts/browser-test-server.mjs`.
6. **Documentation and evidence** — `CLAUDE.md` (recovered), `docs/studio/STUDIO_EXPERIENCE_REFINEMENT_2026-12-18.md` (recovered), this report and the two screenshot sets under `docs/studio/screenshots/`. The pre-existing generated `.next-preview` include entries in `tsconfig.json` were retained; temporary advanced build output and new generated include entries are excluded from recommended commits.

## 7. Production inventory and deployment instructions for a future authorized release

### Inventory (read-only, prepared for the production operator)

Use the release's `server` directory and the service's actual environment (`DATA_DIR`, `DOCUMENT_STORE`, `DATABASE_URL`, database CA, `ASSET_DRIVER`, R2 endpoint/bucket and prefixes). The inventory script uses the same document and asset abstractions as the API. Store the output outside the public web root, with restricted access. Do not copy a production `.env` into this working tree.

```powershell
# Set these two paths to the existing release directory and a private operator-owned output directory.
Set-Location -LiteralPath $ReleaseServerDirectory
npm.cmd run storage:inventory
npm.cmd run storage:inventory -- --verify-files --json (Join-Path $PrivateInventoryDirectory 'rcaas-assets-2026-12-18.json')
```

The first command lists projects, spaces, versions, scans, unreferenced uploads, duplicate candidates, missing assets and unfinished uploads. The second checks expected paths against each stored upload and writes the full JSON inventory. `--verify-files` may increase listing requests on a large bucket; schedule the scan during a suitable window. Review orphan and missing references manually, including historical versions, project covers, independent thumbnails, site photos, galleries and pending uploads. Treat the inventory as evidence for a later approved cleanup; it is not a deletion instruction.

Verified the exact `--verify-files --json` command using a disposable local inventory fixture with one missing referenced scan and one unreferenced stored asset. Both were reported and the JSON was written to `qa-bug-hunt/advanced-inventory-fixture/inventory.json`. No production inventory was executed.

### Release checklist

1. Review the proposed commit groups, quality results and open content/physics/device acceptance items. Create a versioned release from the reviewed changes only. Keep ignored test data, local portable PostgreSQL and `.next-*` build artifacts out of the source revision.
2. Back up the current production database and file data, including images, attachments, upload staging and the current release's configuration. Verify the backups and inventory in a private location. The document-store schema and data-import procedure belong to [deploy/DOCUMENTS.md](../../deploy/DOCUMENTS.md); no new database schema migration is needed for these optional JSON fields. Keep the currently active document-store mode.
3. Build the release using the production site's existing public host configuration, API origin, internal API target and base-path settings. Use `npm ci`, `npm ci --prefix server`, frontend/backend tests and `npm run build` in an isolated release folder. Ensure `check-placeholders` passes. Verify PostgreSQL via a disposable database and the cloud driver via fake S3 before any live operation.
4. On staging with a disposable copy of configuration and synthetic assets, validate signed-in cover upload/crop, draft thumbnail/private image, thumbnail after publish, track preview/save/publish, desktop restriction, visitor enquiry during a delayed/failed scan, website draft/preview/publish, preview-only embedded tour, table/room/event bookings, staff access and retry feedback. Check headers, image URLs and existing `/t`, `/tour`, `/s`, `/studio` and marketing redirects/canonical URLs through the existing IIS/host routing.
5. Once authorized, coordinate the API and frontend release together because the frontend uses new image and preview fields. Follow the established versioned release and IIS/Node service workflow, load the existing service configuration and maintain a single active API instance. Verify the health endpoint, deployed public page metadata, a read-only published tour and a known published client website before opening the editing workflow to staff.
6. If rollback is needed, switch the services back to the previous reviewed release with the existing persisted data and storage driver. Retain the database/file/R2 inventory and backups. New JSON fields are additive and older documents remain readable; assess whether users edited/published after release before rolling back any stored document. Restore only under a separately authorized recovery procedure.

**Final disposition** — the recovered and new changes are ready for review as an uncommitted feature-branch working tree, subject to the known steep-slope case and remaining staging/device/owner checks above.
