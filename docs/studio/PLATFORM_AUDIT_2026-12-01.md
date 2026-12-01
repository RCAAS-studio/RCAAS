# RCAAS platform audit: functionality, stability, viewer movement and camera

Date: 1 December 2026. Working tree: `main` at 35b037b plus the uncommitted finalize/storage-prefix/canonical-login changes listed in `git status`.
Scope: read-only. No code, configuration or data was changed. The only files written are this report and one "Needs fixing" line in `CLAUDE.md`.

## What was run in this audit

| Check | Result |
|---|---|
| Client tests `node --test test/*.test.mjs` | 89 pass, 0 fail |
| Server tests `cd server && npm test` (disk + fake S3) | 220 tests: 218 pass, 0 fail, 2 skipped (PostgreSQL suites; no `API_TEST_DATABASE_URL`) |
| Types `npx tsc --noEmit` | clean |
| Lint `npx eslint .` | 0 errors, 6 warnings (the known ones) |
| Playwright (`test/browser`, `test/critical`) | **not run** (needs a production build and, for `critical`, a GPU). Last recorded pass: 15 Nov 2026 in `CLAUDE.md`. |
| Real R2, IIS host, real phone, real GPU | **not done** |

Everything in sections 3 and 4 comes from reading the code. Where a cause is confirmed it means the code path was traced end to end and the failure follows from it. Where it says hypothesis, it needs the instrumentation described.

---

## 1. Executive summary

**Overall status.** The back end (accounts, projects, uploads, background finalize, storage prefixes, publishing, bookings) is in good shape and well covered by integration tests that pass today. The 3D viewer, which is the product's core, has **no automated test of movement or camera behaviour at all**, and static tracing finds several real bugs that explain both reported problems.

**Feature completion** (130 audited features, 5 not applicable, so 125 counted; method in section 2):

| Status | Count | Share of 125 |
|---|---:|---:|
| Complete and verified | 57 | 45.6% |
| Implemented but not verified | 38 | 30.4% |
| Partially implemented | 19 | 15.2% |
| Broken | 3 | 2.4% |
| Not implemented | 8 | 6.4% |

- Verified complete: **46%**. Implemented (verified or not): **76%**. Counting partial features as half done: **84%**.
- These are unweighted counts. The verified half is almost all server-side; the viewer and navigation areas have 0 verified features.

**Most important incomplete areas**
1. Viewer movement and camera: 3 broken features, 9 partial, 0 verified (sections 3 and 4).
2. Production path never exercised: real R2 with the new key layout, the IIS host (the repo ships Caddy + WinSW, no IIS config), split hosts in a browser, off-machine backup/restore, email from a verified domain.
3. Missing product basics: delete a space, replace a space's scan, cancel an upload, WebGL context-loss recovery.
4. Single-process assumptions: write queues, upload locks and finalize jobs live in one Node process.

**Stability.** Back end: stable under test. Viewer: not stable enough for real-world testing. The movement and camera problems have identifiable, fixable causes (several deterministic), but they will be hit in normal use: during the guided tour, on phones, after choosing a language, after any space switch, and on any device whose frame rate triggers the quality downgrade.

---

## 2. Feature completion matrix

**How it was counted.** Each row is one feature the brief asked about (duplicates between areas merged). Status rules:
- *Complete and verified*: wired front to back, and an automated test that ran **today** exercises the real server path (or the pure logic it depends on). UI-only behaviour cannot reach this status without a browser test run in this audit.
- *Implemented but not verified*: code is present and wired, but the only evidence is reading, a mocked browser fixture, or a browser run recorded earlier and not repeated.
- *Partially implemented*: works for the main case, with a known gap or defect that limits it.
- *Broken*: a traced defect makes it fail in normal use.
- Percentages = count / 125 applicable features.

Status key: **CV** complete and verified, **IV** implemented not verified, **P** partial, **B** broken, **NI** not implemented, **NA** not applicable.

### A. Authentication and accounts (12)

| Feature | Status | Evidence | Missing work | Verification |
|---|---|---|---|---|
| Login | CV | `server/src/routes/auth.js` `/login`; `api.test.js`, `session.test.js`; `auth/AuthPanel.tsx` | – | API tests (ran) |
| Logout | IV | `auth.js` `/logout`; `test/critical/studio.spec.ts` | No server test of logout; browser test not re-run | Run critical spec |
| Session persistence | CV | signed httpOnly cookie, `/session`; `session.test.js`, `security-regressions.test.js` | – | API tests |
| Password reset (forgot + link) | P | `/forgot`, `/reset` tested in `api.test.js` | Email reaches only the Resend account's own address until a domain is verified | Real email to an outside address |
| Change password | CV | `/password`; `api.test.js` | – | API tests |
| Auth middleware and guards | CV | `middleware/auth.js`; `security-regressions.test.js` | – | API tests |
| Roles (admin, owner, member, staff) | CV | `store.js`, guards; `api.test.js` | – | API tests |
| Project access permissions | CV | `propertyIsVisible`/`Manageable`; 404 for other projects tested | – | API tests |
| Collaborators (add/remove, staff) | CV | `properties.js /members`; `api.test.js` | – | API tests |
| Canonical studio sign-in redirect | IV | `src/lib/hosts.ts routeFor`, `src/proxy.ts`; `test/hosts.test.mjs` | Never run in a browser on real split hosts | Browser on staging hosts |
| Shared team sign-in off in production | CV | `sharedLoginAllowed`; `session.test.js` (6 env cases) | – | API tests |
| Accounts in PostgreSQL | P | `usersStore-pg.js`; suite skipped today (no DB) | Production runs on JSON files; only accounts move to PG | Run with `API_TEST_DATABASE_URL` |

### B. Studio project management (11)

| Feature | Status | Evidence | Missing work | Verification |
|---|---|---|---|---|
| Create project | CV | `POST /api/properties`; `api.test.js` | – | API tests |
| Rename project | CV | `PATCH /api/properties/:id`; `api.test.js:223` | – | API tests |
| Delete project | CV | `DELETE`; `api.test.js:236` (spaces are released, not deleted) | – | API tests |
| Project listing (with waiting counts) | CV | `GET /api/properties` | – | API tests |
| Project home / details page | IV | `app/studio/[property]/page.tsx` | No browser test | Browser |
| Ownership | CV | owner-only routes 403/404 tested | – | API tests |
| Status (delivered / archived) | CV | `PUT /:id/status`; `api.test.js` | – | API tests |
| `storagePrefix` persistence | CV | `store.js storageSlug`, `ensureStoragePrefix`; `storage-prefix.test.js` | – | API tests |
| Project-specific asset association | CV | `POST /api/assets { property }`; disk + fake S3 tests | Real bucket untried (see C) | API tests |
| Kind of place | CV | `PUT /:id/kind`; API test | – | API tests |
| Features per project | CV | `PUT /:id/features`; enforcement tested | – | API tests |

### C. Asset management (18)

| Feature | Status | Evidence | Missing work | Verification |
|---|---|---|---|---|
| Upload Gaussian splat (LCC folder/ZIP) | CV | `routes/assets.js`; `api.test.js`, `finalize-jobs.test.js` | – | API tests |
| Multiple files per upload | CV | declared file lists; tests | – | API tests |
| Chunked / resumable (incl. after reload) | CV | `upload.ts startOrResume`; `upload-resume.test.mjs` | Not tried in a real file picker | Client + API tests |
| Upload progress UI | IV | `Uploader.tsx`, "Processing on the server" | No browser test | Browser |
| Upload cancellation | NI | No abort/cancel in `upload.ts`, `Uploader.tsx`, `NewProjectDialog.tsx` | Cancel button, abort chunks, delete staging | – |
| Upload retry | CV | 3 retries per chunk, finalize retry; tests | – | Client + API tests |
| ZIP extraction safety | CV | traversal, links, device names, bombs, CRC; tests | – | API tests |
| Asset metadata / SHA-256 | CV | `assetCatalog.js`; tests | – | API tests |
| Asset deletion (reference-protected) | CV | `DELETE /api/assets/:id`; `assets-privacy.test.js` | – | API tests |
| Asset replacement (swap a space's scan) | NI | No route or UI changes a space's `splat` | Replace scan, keep hotspots | – |
| Asset privacy (draft vs published) | CV | `assetAccess.js`; `assets-privacy.test.js` | – | API tests |
| Legacy asset access | CV | records without prefix stay at `S3_PREFIX<id>/`; tests | – | API tests |
| Local storage driver | CV | `storage.js`; disk run of the suite | – | API tests |
| R2 / S3 driver | IV | `storage-s3.js`; fake S3 run of the suite | Never exercised against the real bucket with current keys | Staging against R2 |
| Asset streaming (proxy, ranges, cache headers) | IV | `GET /api/assets/:id/*` | API proxies every scan byte; no CDN design | Load test, real host |
| Storage panel / idle-upload removal | CV | `routes/storage.js`; `assets-privacy.test.js` | Admin-triggered only | API tests |
| Purge unused finished uploads | NI | listed only (`assets:unused`) | Retention rule (owner decision) | – |
| Model conversion (FBX/OBJ to GLB, worker) | IV | `modelConvert.worker.ts` | No real FBX tried | Browser |

### D. New Project workflow (6)

| Feature | Status | Evidence | Missing work | Verification |
|---|---|---|---|---|
| Initial scan held upload (`hold: true`) | CV | `finalize-jobs.test.js` dialog flow; client test | – | API + client tests |
| Project creation with starter | CV | API tests | – | API tests |
| Initial scan association (`storeInProject`) | CV | files under project prefix; 409 rules tested | – | API tests |
| Retry after failed creation | IV | `NewProjectDialog.tsx` keeps the checked upload | Failure messages never seen on screen | Browser with injected failures |
| Retry after failed storage ("Try the first space again") | IV | same | same | same |
| Orphaned upload prevention | P | held/unfinished uploads stay `staging` | No automatic expiry; removed only when an admin runs idle removal | API test exists for removal |

### E. Large file processing (8)

| Feature | Status | Evidence | Missing work | Verification |
|---|---|---|---|---|
| Chunk validation | CV | declared sizes, unexpected/oversized chunks; tests | – | API tests |
| Background finalization (202 + job) | CV | `assets.js startJob`; `finalize-jobs.test.js` | – | API tests |
| Finalization status API | CV | `GET /:id/finalize` | – | API tests |
| Client polling | CV | `api.ts finishUpload`; `upload-resume.test.mjs` | – | Client tests |
| Retry after failure | CV | 5xx keeps, 4xx forgets; tests | – | Tests |
| Interrupted processing / Node restart | CV | killed API restarted on same data; `recoverExtraction` | – | API tests |
| Duplicate finalization prevention | CV | upload lock held by job (`writeQueue.test.js`) | – | API tests |
| Multi-process / multi-instance safety | NI | jobs, locks and queues are in-process maps | Shared lock or single-instance guarantee | – |

### F. Scene and space management (12)

| Feature | Status | Evidence | Missing work | Verification |
|---|---|---|---|---|
| Create space from upload | CV | API tests | – | API tests |
| Scene doc save/load (hotspots, colliders, tracks) | CV | `PUT /api/scenes/:id`, revisions; tests | – | API tests |
| Studio editing UI | IV | `studio/editor/*`; mocked-renderer Playwright fixtures | Fixtures not re-run; no GPU editing test | Browser |
| Delete space | NI | no scene DELETE route or UI; project delete only releases spaces | Delete (with published snapshot handling) | – |
| Move space between projects | CV | `POST /api/scenes/:id/property`; test | – | API tests |
| Scene settings | P | colour, unit-scale calibration saved | Studio "Feel" sliders (eye level, wall clearance, near clip, speed) and Movement mode are **session-only**: never saved (`sceneDoc.ts` writes fixed camera values), reset on every load | Code reading |
| Scene metadata | CV | title/tagline/format; tests | – | API tests |
| Persistence (atomic writes, queues, 409) | CV | `dataDir.test.js`, revision tests | single process only | Tests |
| Loading (draft for studio, published for tour) | CV | `isPublicTour` + published routes; tests | – | API tests |
| Sharing (embed keys, allowed sites, QR, links) | CV | `api.test.js /api/embed` | QR not scanned on a phone | API tests |
| Publish / unpublish / versions / revert / restore | CV | `api.test.js` | – | API tests |
| Undo / redo | IV | `history.ts`; critical spec | not re-run | Browser |

### G. Gaussian splat viewer (18)

| Feature | Status | Evidence | Missing work | Verification |
|---|---|---|---|---|
| Splat loading (LCC streaming) | IV | `useSceneManager.ts`; critical spec saw native instanced draws on RTX 4070 Ti (15 Nov) | not re-run; no low-end device | Real GPU, low-end Android |
| Camera initialization (spawn, floor snap, stand-back) | P | `useLccWalker.reset`, `App.tsx standBack` | Floor probe starts 8 m above and takes the first standable hit (section 4, B-8) | Instrumentation |
| Fly mode | IV | `useLccWalker` fly branch | – | Browser |
| Camera rotation (drag / touch look) | IV | walker mouse/touch handlers | no `buttons` check (section 4, B-10) | Browser |
| Zoom (orbit zoom, fly speed wheel) | IV | `walkerConfig.zoomOrbit`, `scaleFlySpeed` | – | Browser |
| Visitor Orbit mode | IV | `frameAerial`, `aimOrbit` | resets on quality reload (B-5) | Browser |
| Studio Orbit tool | **B** | `SceneInspector.tsx:55` sets `walkerCfg.mode='orbit'`; `orbitTarget` only set by visitor `frameAerial` (`App.tsx:145`) | Orbits world origin `[0,1,0]` or a stale target | Section 4, B-4 |
| Character integration | NA | avatar removed by design (`useLccWalker.ts:51`) | – | – |
| Scene switching | P | `load()` unloads previous renderer | Walk mode reset; stale FPS monitor can reload the previous space (B-6) | Instrumentation |
| Camera reset (Reset view) | IV | `flyReset` | – | Browser |
| Loading state and progress | IV | `LoadingGate`, `EnterGate` | – | Browser |
| Error handling (failed space, no WebGL2) | IV | `failed` state; `App.tsx` no-WebGL2 enquiry branch | – | Browser |
| Large scene performance | P | tier guess + FPS downgrade | Downgrade = full reload mid-visit, disables input, empties collision for a while (A-4) | Low-end device |
| Memory cleanup | IV | `LCCRender.unload`, mesh/pano `dispose`, `LCCRender.dispose` on unmount | No repeated-switch memory test | DevTools memory over 20 switches |
| WebGL context loss / restore | NI | no `webglcontextlost` handler anywhere in `src` | Overlay + reload on loss | – |
| Guided tour (autoplay) | **B** | `App.tsx playSequence:197-221` | Can't be interrupted in the 700 ms gaps; input ignored there (A-1/B-2) | Section 3 |
| Camera tracks and arrival glide | IV | `useCameraDirector.ts` | Empty path latches `flying` (A-6) | Browser |
| Studio Preview Walk / Fly | **B** | Preview reads the studio's global `walkerCfg.mode` (`useLccWalker.ts:429`) | Walk behaves as Fly or Orbit (A-5) | Section 3 |

### H. Character and navigation (15)

| Feature | Status | Evidence | Missing work | Verification |
|---|---|---|---|---|
| Character initialization | NA | no character | – | – |
| Walking | P | walker walk branch | gated and reset in several ways (section 3) | Browser |
| Running (Shift / Run) | IV | `useLccWalker.ts:446` | – | Browser |
| Keyboard controls | P | window listeners | swallowed while a `<select>`/checkbox has focus (A-2) | Browser |
| Mouse controls | IV | drag-look | stuck-drag hazard unconfirmed (B-10) | Browser |
| Touch joystick | IV | `TouchControls.tsx` | latches when controls hide mid-hold (A-3/B-3) | Real phone |
| Collision detection | IV | `intersectsCapsule` + `withColliders`; box math unit-tested | SDK push-out semantics undocumented (rule 7) | Instrumentation |
| Gravity / jump | P | walk branch | Always on in the studio; idle push-out drift unmeasured (B-7) | Instrumentation |
| Ground detection / floor snap | P | `findFloorBelow` | first hit from 8 m above (B-8) | Instrumentation |
| Camera follow | NA | no character | – | – |
| Character rotation | NA | no character | – | – |
| Movement boundaries (catch fall) | P | `catchFall` | stale `safeGround` teleports (B-9) | Browser |
| Input focus handling | P | `isTypingTarget` | too broad (A-2) | Browser |
| Animation state | NA | no character | – | – |
| Controller cleanup | IV | effects with cleanup; one walker, one director, one Canvas | no test | Code reading |

### I. Tours application (9)

| Feature | Status | Evidence | Missing work | Verification |
|---|---|---|---|---|
| Public tour access (published only) | CV | published routes; tests | – | API tests |
| Navigation between spaces (rail, portals, floor map) | IV | `Viewer.tsx`, `FloorMap.tsx` | – | Browser |
| Hotspots (types, reveal, markers) | IV | `features/hotspots` | – | Browser |
| Booking from hotspots | CV | reservations API; tests | – | API tests |
| Mobile support | IV | touch controls, layouts | never tried on a real phone (joystick bug, A-3) | Real phone |
| Embeds (keys, allowed sites) | CV | `/api/embed`; tests | – | API tests |
| AI concierge | IV | `ConciergePanel.tsx`, `claude.js` | no real key used | Staging with key |
| Measure tool | IV | `MeasureTool.tsx` | touch untested | Browser |
| Languages (EN / नेपाली / 中文) | IV | `i18n.ts` | – | Browser |

### J. Public website (8)

| Feature | Status | Evidence | Missing work | Verification |
|---|---|---|---|---|
| Homepage | IV | `(marketing)` routes; Playwright marketing specs (not re-run) | – | Browser |
| Services | IV | same | – | Browser |
| Contact form to leads API | CV | `POST /api/leads`; tests | team email limited by Resend | API tests |
| Login redirection | IV | `hosts.ts`; `hosts.test.mjs` | real hosts | Browser |
| Navigation | IV | `Header.tsx`, `MobileMenu` | – | Browser |
| Responsive layout | IV | recorded checks 320–1920 px | – | Browser |
| Publication safety (placeholder gate, noindex drafts) | CV | `publication-safety.test.mjs` (ran) | – | Client tests |
| SEO structured data / sitemap | CV | `marketing-schema.test.mjs` (ran) | Search Console setup | Client tests |

### K. Production readiness (13)

| Feature | Status | Evidence | Missing work | Verification |
|---|---|---|---|---|
| API configuration check | P | `deploy/check-config.mjs`; `deployment.test.mjs` | Fixed `C:/RCAAS` paths and `127.0.0.1:4000` describe the WinSW layout, not IIS | Run on the host |
| CORS / origin rules | CV | `publicUrls.js originAllowed`; tests | – | API tests |
| IIS reverse proxy | NI | repo ships `Caddyfile` + WinSW XML; IIS only mentioned as a port conflict in `deploy/README.md` | ARR/URL Rewrite rules: keep Host, route `/api/*` on every host, timeouts, body limits | Staging on IIS |
| Separate public/studio/tours/API hosts | IV | proxy + host map; tests | browser on real DNS/TLS | Staging |
| Backup | P | `npm run backup` | bucket upload untried; skips `ASSET_DIR` outside `DATA_DIR`; no R2 backup; no schedule | Run on host |
| Restore | P | `restore-check.mjs`, local rehearsal | off-machine restore never done | Restore drill on host |
| Logging | P | console logs | no structured logs, levels or rotation | – |
| Error handling (no internals to clients) | CV | `index.js` handler; tests | – | API tests |
| Security (headers, CSP, rate limits, guards) | CV | `security-regressions.test.js`, `rateLimit.test.js` | `npm audit` not re-run today | Tests |
| Health check | CV | `/api/health` disk/data/DB; test | – | API tests |
| Performance (first frame on low-end 4G, CDN) | NI | never measured | measure, then design CDN delivery that keeps revocation | Field test |
| Multi-process concurrency | P | write queues, 409 on stale saves | in-process only | – |
| Email / SMS / WhatsApp delivery | P | outbox retries tested | Resend domain unverified; SMS/WhatsApp keys absent | Real sends |

### Summary by area

| Area | Features | CV | IV | P | B | NI | NA |
|---|---:|---:|---:|---:|---:|---:|---:|
| A Auth | 12 | 8 | 2 | 2 | 0 | 0 | 0 |
| B Projects | 11 | 10 | 1 | 0 | 0 | 0 | 0 |
| C Assets | 18 | 11 | 4 | 0 | 0 | 3 | 0 |
| D New project | 6 | 3 | 2 | 1 | 0 | 0 | 0 |
| E Large files | 8 | 7 | 0 | 0 | 0 | 1 | 0 |
| F Scenes | 12 | 8 | 2 | 1 | 0 | 1 | 0 |
| G Viewer | 18 | 0 | 10 | 3 | 3 | 1 | 1 |
| H Navigation | 15 | 0 | 5 | 6 | 0 | 0 | 4 |
| I Tours | 9 | 3 | 6 | 0 | 0 | 0 | 0 |
| J Website | 8 | 3 | 5 | 0 | 0 | 0 | 0 |
| K Production | 13 | 4 | 1 | 6 | 0 | 2 | 0 |
| **Total** | **130** | **57** | **38** | **19** | **3** | **8** | **5** |

---

## 3. Character movement investigation (Problem A)

### What "character" is in this code

There is no character. `useLccWalker.ts:51` and `walkerConfig.ts:15`: the third-person avatar, boom and feet-anchored capsule were removed. "Walking" is the camera itself in **Walk** mode: a capsule from eye height down, gravity, `renderer.intersectsCapsule` push-out. Pointer lock is not used any more (no `requestPointerLock` in `src`); looking is press-and-drag.

### The input-to-movement path

1. `useLccWalker.ts:116-269`: one effect (deps `[gl, camera]`, both stable) adds `keydown`/`keyup`/`mousemove`/`mouseup`/`blur` on `window`, `mousedown`/`wheel`/touch on the canvas. Key codes go into a `Set`.
2. `useLccWalker.ts:397-542`: one `useFrame`. Each frame:
   - `canControl` (line 419) = `enabledRef && (studio || dragging || touch device || visitor Walk/Fly)`.
   - `enabled` comes from `App.tsx:76`: **`mgr.ready && !mgr.loading && !flying`**.
   - `moveAllowed` (line 458) = studio, or visitor Walk/Fly/Orbit.
   - `mode` (line 429) = Orbit / Fly from the visitor mode, **otherwise the global `walkerCfg.mode`**.
   - Walk: wish vector from keys/joystick, gravity, `resolve()` twice, `catchFall()`.
3. Calls `LCCRender.update()` (the only call per frame).

So movement stops whenever any one of these is false: `ready`, `!loading`, `!flying`, visitor in Walk, key reaching `window` with a non-form target. Each has a trigger in normal use.

### Root causes found (most likely first)

**A-1. The guided tour swallows input in its pauses (confirmed, Broken).**
- `App.tsx:197-221` `playSequence`: after each view arrives it waits `setTimeout(step, 700)` and **does not clear `flying`**. The walker stays disabled for the whole tour, gaps included.
- `useCameraDirector.ts:80-82, 127-131`: the "any input aborts" listener calls `stop()`, which only acts `if (flying.current)`. In a gap no flight is running, so a key, click, wheel or drag does nothing, and 700 ms later the next view starts. The sequence also loops forever (`i = (i + 1) % list.length`).
- Result: the visitor presses W or drags and nothing happens; a held key only works because key repeat eventually lands inside a flight and aborts it.
- Also by design but contributing: every space opens with a 2.6 s arrival glide (`App.tsx:235-255`, `Viewer.tsx:175-180`) that disables the walker the same way.

**A-2. Keys are ignored while a dropdown or checkbox has focus (confirmed).**
- `isTypingTarget` (`useLccWalker.ts:31-36`) treats every `INPUT` and `SELECT` as typing, including checkboxes, radios and range sliders.
- The tour has `<select>`s that keep focus after use: language (`Viewer.tsx:591`), building (`Viewer.tsx:876`), dining place (`Viewer.tsx:265`). After picking one, W/A/S/D are dropped and the arrow keys change the dropdown's value instead of moving. The tour's own 1–4 key handler (`Viewer.tsx:139`) is blocked the same way.
- The studio's sliders, number boxes and selects do the same.
- Clicking the 3D view moves focus off the control, which is why it "sometimes" works again. The mode-rail buttons already work around this with `blur()` (`Viewer.tsx:646`); nothing else does.

**A-3. The phone joystick latches (confirmed by code and the Pointer Events spec; needs a phone to see).**
- `Viewer.tsx:370` mounts `<TouchControls visible={controllable} />`, and `controllable` is false while flying, loading or not ready.
- `TouchControls.tsx` returns `null` when not visible but stays mounted. Its zone div is removed mid-hold, so its `onPointerUp`/`onLostPointerCapture` never run (capture loss on a removed node is reported to the document, not to React's handler). `touch.move` keeps its last value and `idRef` keeps the old pointer id.
- Its reset (`useEffect(() => () => {...}, [])`) runs only on unmount.
- Result: after any flight, arrival or quality reload that starts while the thumb is on the stick, the camera keeps walking with no thumb on it (Problem B) **and** the stick ignores every new touch (`if (idRef.current != null) return`). Switching mode unmounts it, which is the "reinitialize fixes it".

**A-4. The quality downgrade reloads the space mid-visit (confirmed mechanism; device-dependent).**
- `useSceneManager.ts:180-189`: if the median frame rate stays under the floor for three 5 s windows, it persists a lower tier and calls `load(sceneId)` again. `loading` goes true, so the walker is off for the whole reload, and the loading gate covers the view.
- After the reload the scan's collision mesh is empty until its chunks stream in again (recorded in `CLAUDE.md` §5). In Walk, gravity then has nothing to stand on: the camera falls and `catchFall` teleports it, repeatedly, until collision returns.
- `persistMeasuredTier` stores the lower tier per device, so **the next page load starts at that tier and never reloads mid-visit**. That matches "reloading fixes it" exactly, and explains why it only happens on some machines and only once.

**A-5. Studio Movement mode leaks into Preview (confirmed, Broken).**
- `SceneInspector.tsx:55-58` writes the module-global `walkerCfg.mode`. In Preview the walker uses it for Walk (`useLccWalker.ts:429`).
- Studio set to Fly: Preview's Walk has no gravity. Studio set to Orbit: Preview's Walk orbits a point, and W/S only dolly. It never resets during the session.

**A-6. Walk mode silently drops back to Viewpoints on every space change (confirmed, intended by `CLAUDE.md` §6.1, but invisible to visitors).**
- `App.tsx:270-272` calls `resetNavMode()` on every new space: portals, the spaces rail, floor change, the concierge, the website's "View in 3D". After that WASD does nothing (looking still works) until Walk is chosen again.
- Only the mode rail's highlight shows it changed.

**A-7. A track with an empty path disables input until something resets it (latent).**
- `useCameraDirector.ts:86` returns without calling `onDone` when `path` is empty, so `flying` (set just before in `App.tsx:190`) stays true: no movement and no looking.
- The studio prevents deleting the last waypoint (`TrackInspector.tsx:104`), but `server/src/migrate.js:12` accepts tracks with no keyframes, so an imported or hand-edited doc can produce one.

### Checked and ruled out

- **Duplicate listeners or controllers:** one Canvas (`App.tsx:569`), one walker, one director, effects keyed on stable `gl`/`camera`, StrictMode off.
- **The XGRIDS SDK taking input:** the bundle registers only `abort`, `complete`, `error`, `message`, `pagehide`, `pageshow`.
- **Pointer lock:** not requested anywhere.
- **Invisible overlays:** `.vw-arrive`, `.vw-vf`, `.hs-layer`, `.ms-layer`, `.tc` all have `pointer-events: none`. Keyboard listeners are on `window`, so overlays can't block keys.
- **Stuck keys after focus loss:** `blur` and `visibilitychange` clear them (`useLccWalker.ts:236-239`).
- **Coordinate-space disagreement:** the walker moves the camera in world space, and collision is queried in world space through the scan root's transform (`renderer.root`), so they agree.

### Severity

A-1, A-3, A-5: high (normal use, deterministic). A-2, A-4: medium-high (common triggers). A-6: medium (UX). A-7: low.

### Recommended fixes (not applied)

- **A-1:** keep the sequence's abort live in the gaps: clear `seq.current` from the same window listener the director uses (or have `stop()` end the sequence too), and set `flying` false during the 700 ms wait. Stop after one pass instead of looping.
- **A-2:** narrow `isTypingTarget` to text entry (`input` types text/search/email/number/tel/password, `textarea`, contenteditable). Blur tour `<select>`s after `change`, as the mode rail already does.
- **A-3:** in `TouchControls`, when `visible` goes false, zero `touch.move`, clear `idRef` and the knob (an effect on `visible`). Better: keep the zone mounted and hide it with CSS.
- **A-4:** don't reload the space under a visitor in Walk: defer the downgrade to the next space switch, or wait until collision answers before re-enabling gravity (keep Walk in "fly" until `intersectsCapsule` hits under the camera).
- **A-5:** keep the studio's mode separate from the walker the visitor uses (e.g. `studioMode` vs `walkerCfg.mode`), and reset to `walk` on entering Preview.
- **A-6:** product decision: keep Walk when the visitor chose it, or show "Walk mode off, press 2" after a switch.
- **A-7:** in `play()`, call `onDone(false)` when there's nothing to play; drop empty tracks in `migrate.js`.

### Regression tests needed

Browser tests (Playwright, real build; the 3D can run in software for input logic as long as the tier downgrade is pinned off):
1. Walk + W moves the camera, after the arrival, after a space switch (and Walk chosen again), and after a view flight.
2. Change language in the `<select>`, then press W: the camera moves and the language doesn't change.
3. Start the guided tour, press W during a gap: the tour stops and the camera moves.
4. Phone project: hold the joystick, start a view flight, release; the camera must not move after the flight, and the joystick must work again.
5. Studio Movement mode = Orbit, open Preview, choose Walk: gravity applies and W walks.
6. Force a tier downgrade (test hook): Walk input works after the reload and the camera does not fall.
7. Unit: `play()` with an empty path calls `onDone`.

---

## 4. Gaussian splat camera investigation (Problem B)

### Who writes the camera

| Writer | Where | When |
|---|---|---|
| Walker (rotation every frame from yaw/pitch; position in walk/fly/orbit) | `useLccWalker.ts:449-527` | every frame while `canControl` |
| Director (position + rotation along a spline) | `useCameraDirector.ts:145-176` | during a flight |
| Scene manager (spawn position; fov reset to 60) | `useSceneManager.ts:141`, `lccConfig.ts:125` | every load, including quality reloads |
| `reset()` + floor snap | `useLccWalker.ts:554-562` | every new space, day/night switch, floor-map jump, leaving Fly/Orbit |
| `standBack()` + `arrive()` | `App.tsx:235-255`, `Viewer.tsx:175-180` | every new space in the tour |
| `frameAerial`, `flyReset`, aerial enter/exit, `goToWp`, `lookAtHotspot`, `goToHotspot` | `App.tsx` | on those actions |
| `catchFall` | `useLccWalker.ts:316-338` | Walk, after falling 6 m or below the scan |

Frame order: scene manager's FPS sample, then director, then walker (hooks are called in that order in `Stage`), then `LCCRender.update()`, then R3F renders. Every writer except two calls `adoptCameraOrientation()` afterwards, so the walker doesn't snap the view back. The two that don't only change position (`useSceneManager.ts:141`, studio "drop to floor").

### Root causes found

**B-1. Planned automatic moves that read as "the camera moved by itself" (confirmed, by design).** The 2.6 s arrival glide on every new space (portals included); concierge answers that fly to a hotspot; the website's "View in 3D" sending the tour to a view; the guided tour. These are features, but the next three bugs make them feel uncontrolled.

**B-2. The guided tour keeps moving after the visitor tries to take control (confirmed, Broken).** Same cause as A-1: input in a 700 ms gap is ignored and the next flight starts. Dragging to look during a gap does nothing, then the camera flies off.

**B-3. Phone joystick drift (confirmed, same cause as A-3).** A latched `touch.move` walks the camera with no thumb on the stick once controls come back.

**B-4. The studio Orbit tool orbits the wrong point (confirmed, Broken).** `orbitTarget` is set only by the visitor's `frameAerial` (`App.tsx:145`). In the studio it is `[0, 1, 0]` (world origin, `walkerConfig.ts:30`) or whatever the last Preview Orbit left. Choosing Orbit throws the camera to that point at 4 m (`placeOrbit`, every frame because the studio always has control). The same happens in Preview Walk when the studio mode is Orbit (A-5).

**B-5. The quality reload changes the view (confirmed mechanism).** A mid-visit reload (A-4) runs `tuneCameraForRoom` (fov back to 60, so a track with its own fov visibly zooms) and `scaleWalkerCfg` (orbit distance back to 4 m, so Orbit jumps; studio speed/eye-height changes lost). In Walk, and **always in the studio** (where Walk with gravity is the default), the empty collision after reload makes the camera fall and teleport.

**B-6. A stale quality monitor can send the visitor back to the previous space (confirmed logic; frequency unknown).**
- `fpsMonitor.current` is replaced only when a space finishes loading (`useSceneManager.ts:180`). During a switch from A to B, A's monitor keeps sampling the heavy loading frames, and its `onDowngrade` closure calls `load('A')` (line 187).
- B is torn down, A reloads, and `App.tsx:266` sees `settledIn === 'A'` and skips the reset, so the camera lands at A's spawn (`useSceneManager.ts:141`) with B's orientation and no arrival.
- Needs a device near the frame-rate floor: 2 bad windows in A, then the switch.

**B-7. Idle drift in Walk from gravity and push-out (mechanism confirmed; size unmeasured).**
- In Walk, gravity runs every frame with no keys held (`useLccWalker.ts:509-518`): the camera sinks a few millimetres, then `resolve()` applies the SDK's full 3D push-out (`pos.x/y/z += delta`, lines 353-355).
- On a sloped or noisy scan floor, or touching a wall, the push-out has a sideways part, so the camera creeps.
- The header comment (line 60) says to resolve horizontal and vertical separately; the code resolves after each move but applies the whole delta both times.
- The size depends on what `intersectsCapsule` returns, which XGRIDS doesn't document (rule 7). The studio always has gravity on, so it would show there too.

**B-8. Floor snap can land on the wrong surface (mechanism confirmed; frequency needs instrumentation).**
- `reset()` probes from **8 m above** the spawn downward in 0.8 m steps and stands on the first clear push-out (`useLccWalker.ts:289-296`, `collision.ts:61-82`). If a ceiling, roof or upper floor is in the collision mesh, the first hit can be that surface, not the floor below.
- If collision chunks are still streaming at `ready`, it can hit a partial mesh. That differs between a cold load and one served from the SDK's IndexedDB cache (`useIndexDB: true`), which fits "intermittent, reload fixes it".
- It runs on every space open, every day/night switch (`App.tsx:277`, so the "keeps your view" switch can move the camera vertically) and every floor-map jump (`App.tsx:99`). It runs in Viewpoints mode too, because `walkerCfg.mode` is `walk` regardless of the visitor's mode.

**B-9. Fall recovery teleports to a stale place (confirmed).**
- `safeGround` is updated only on frames walked in Walk mode and by `reset()`. Flights, Viewpoints and Fly don't update it.
- Choosing Walk does not snap to the floor (the aerial effect, `App.tsx:160-180`, handles only Fly/Orbit). So after flying a track to a spot with no floor directly below (a gallery, a mezzanine edge), choosing Walk drops the camera 6 m and then teleports it back to wherever the visitor last walked, or to the spawn.

**B-10. A look-drag can stay on with no button held (hypothesis).** `onMouseMove` turns the view whenever `dragging` is set (`useLccWalker.ts:162`) and never checks `e.buttons`. `dragging` is cleared only by a `mouseup` on this window or a window blur. A missed `mouseup` (released outside an embedded tour's iframe in some browsers, a native drag starting, a context menu taking the release) leaves every later mouse move turning the camera until the next click.

**B-11. Brief rotation fight at the start of an effect-started flight on phones (minor).** `arrive()` runs from a React effect, so `setFlying(true)` commits a frame or more after the director starts. On touch devices `canControl` is always true, so the walker rewrites rotation from yaw/pitch after the director in those frames: a short jitter.

### Checked and ruled out

- **Two controllers in one frame:** the director and walker do run in the same frame, but the walker is disabled during flights (`enabled` includes `!flying`). The only overlap is B-11.
- **Orbit overwriting first-person:** Orbit runs only in Orbit mode, apart from the studio mode leak (A-5/B-4).
- **Stale camera reference:** the camera from `useThree` is never replaced.
- **Camera parented to the scan:** the R3F default camera has no parent. Only the scan's `renderer.root` and model matrix move.
- **Scene transforms applied twice:** `LCC_MODEL_MATRIX` goes to the SDK once per load; the author transform goes to `renderer.root`.
- **Quaternion/Euler:** yaw/pitch are composed Y then X, and read back with `'YXZ'`; roll is never introduced.
- **Old scene's loop still running:** there is no per-scene loop; `LCCRender.update()` is called once per frame.
- **Stale saved state:** `preFly` and `arrival` are cleared on every switch (`App.tsx:273-274`).

### Severity

B-2, B-3, B-4: high. B-5, B-6, B-8, B-9: medium (intermittent, explain "reload fixes it"). B-7: unknown until measured. B-10: low-medium. B-11: low.

### Recommended fixes (not applied)

- **B-2, B-3, B-4:** as A-1, A-3, A-5. For the studio Orbit tool, set `orbitTarget` from the surface under the centre dot (or the space's middle) when Orbit is chosen.
- **B-5, B-6:** clear `fpsMonitor.current` at the top of `load()` so the old space's monitor can't fire. Keep fov and orbit distance through a same-space reload.
- **B-7:** when grounded with no input, skip gravity (or apply only the vertical part of a floor push-out, and cancel a sideways part under a small threshold). Measure first (below).
- **B-8:** probe from the spawn's own height (plus a step height), not 8 m above. Retry the snap once collision answers instead of trusting the first frames after `ready`.
- **B-9:** snap to the floor when Walk is chosen, and set `safeGround` there.
- **B-10:** in `onMouseMove`, if `dragging && e.buttons === 0`, let go.

### Instrumentation to confirm the open ones (dev-only, no behaviour change)

Add a ring buffer in the walker frame and director, dumped from the console (`window.__camTrace()`), recording per frame:
`t, dt, enabled, canControl, mode, navMode, flying(state and director), loading, ready, keys[], dragging, buttons, touch.move, grounded, vel.y, pos, yaw, pitch, last resolve delta, which writer ran (director / walker / reset / catchFall / standBack / flyReset)`.

Then:
- **B-7:** stand still in Walk for 30 s on a sloped and on a flat floor. Any position change with `keys` empty and `grounded` true is drift; the deltas show its size.
- **B-8:** log every `dropToFloor` result against the spawn height, cold load vs reload.
- **A-4, B-5, B-6:** force the monitor (a dev flag to fire `onDowngrade` after 2 s) and watch `loading`, the fall, and which space `load()` reloads.
- Real-GPU runs: `scripts/critical-studio-runtime.mjs` already drives a real capture on this PC's GPU and is the place to add these.

---

## 5. Viewer stability

**Memory leaks.** None found by reading. Each switch unloads the previous LCC renderer (`LCCRender.unload`) or disposes the model/360 video, a superseded load is unloaded, and unmount calls `LCCRender.dispose()`. Not measured: no repeated-switch memory test. The SDK caches tiles in IndexedDB (`useIndexDB: true`) with no size limit visible in our code.

**Duplicate loops.** None. One Canvas with `frameloop="always"`, one walker frame owning the single `LCCRender.update()`. The measure tool and plan marker each run their own `requestAnimationFrame` loop only while open, and cancel it on close.

**Lifecycle issues.**
- Stale FPS monitor across a space switch (B-6).
- A quality downgrade is a full reload under the visitor (A-4, B-5).
- `TouchControls` hidden but mounted (A-3).
- Studio "Feel" settings and Movement mode are global, unsaved and reset by every load (F, Scene settings).
- `walkerCfg` is a module singleton, so it survives client-side navigation between studio and tour in the same tab.

**Performance concerns.**
- `frameloop="always"` renders at full rate even behind the start screen and when nothing moves (battery and heat on phones).
- `HotspotProjector` allocates a new list each frame (GC churn).
- First frame on a low-end Android over 4G has never been measured.
- Every scan byte is proxied through the API (no CDN).
- `preserveDrawingBuffer` is on in the studio (intended, for thumbnails).

**WebGL concerns.**
- No `webglcontextlost`/`restored` handling anywhere. Mobile GPUs and backgrounded tabs lose contexts; the result is a black view until reload (another "reload fixes it").
- No WebGL2 means the enquiry-only fallback (works by design).
- The tier monitor treats low frame rate in software rendering (headless, remote desktop) as a weak device and reloads.

---

## 6. Test coverage

**Counts (this audit)**

| Suite | Kind | Tests | Run today |
|---|---|---:|---|
| `test/*.test.mjs` | unit + client integration (fake API) | 89 | yes, all pass |
| `server/test/*.test.js` | API integration (real Express, disk and fake S3) | 220 | yes: 218 pass, 2 skipped (PostgreSQL) |
| `test/browser/*.spec.ts` | Playwright, desktop + phone projects, mostly mocked renderer | 23 | no |
| `test/critical/studio.spec.ts` | Playwright, real API + production build + real GPU capture | 3 | no |
| Real R2 | – | 0 | – |
| Production route tests on the real host | – | 0 | – |
| Manual browser verification | recorded in `CLAUDE.md` per feature | – | not repeated |

**What is covered well:** auth, permissions, uploads, resume, finalize jobs and restart, ZIP safety, storage prefixes, legacy keys, publishing and snapshots, bookings and conflicts, leads and retries, rate limits, host routing logic, publication safety. Viewer-adjacent pure logic: `findFloorBelow`, `isClear`, `capsuleBoxPush`, `withColliders`, hotspot move maths.

**Not covered at all:** anything in `useLccWalker`, `useCameraDirector`, `navMode`, `Viewer` mode switching, autoplay, arrival, `TouchControls`, the FPS monitor's reload, scene switching, WebGL context loss.

**Missing tests (from the brief, each needs a real browser):**
1. Movement after scene load (after the arrival glide).
2. Movement after a scene switch (Walk chosen again; and the mode-reset behaviour itself).
3. Movement after clicking UI controls: language `<select>`, building `<select>`, a button, Space on a focused button.
4. Movement after focus/pointer is lost and regained (blur, tab hidden, mouse released outside an iframe).
5. Camera stability while walking still (drift, B-7).
6. Camera stability after splat load (spawn snap, B-8) and after a quality reload (B-5).
7. Camera stability after a scene switch (stale monitor, B-6).
8. Guided tour interruption in a gap (A-1/B-2).
9. Repeated walker/director setup (mount/unmount the tour 10 times; one listener set, one loop).
10. Repeated splat load/unload (20 switches; renderer count, GPU memory from `mgr.stats()`).
11. Large scene loading on a low-end device (first frame < 5 s target).
12. Tab hidden and shown during a flight and during Walk.
13. Phone joystick across a flight (A-3).

**Needs real hardware:** splat rendering quality, frame rate and tier behaviour (headless runs at ~1.6 fps and always downgrades), touch on a real phone, WebGL context loss, R2 latency, IIS proxying.

---

## 7. Prioritised work plan

### P0: critical bugs in normal use

| # | Problem | Expected | Files | Suggested implementation | Acceptance |
|---|---|---|---|---|---|
| P0-1 | Guided tour ignores input in its gaps and keeps flying | Any key/drag/wheel/tap on the view stops the tour at once | `App.tsx` `playSequence`, `useCameraDirector.ts` | End the sequence from the input listener even with no flight; set `flying` false during the wait; one pass, not a loop | Browser test 8 passes; W during a gap moves the camera |
| P0-2 | Phone joystick latches and drifts | Releasing or hiding the stick always stops movement; the stick always takes a new touch | `TouchControls.tsx`, `Viewer.tsx:370` | Reset `touch.move`, `idRef` and the knob when `visible` goes false, or keep it mounted and hide with CSS | Test 13 passes on a real phone |
| P0-3 | Studio Movement mode leaks into Preview; studio Orbit orbits the origin | Preview Walk always walks; studio Orbit circles what you look at | `SceneInspector.tsx`, `useLccWalker.ts:429`, `walkerConfig.ts` | Separate studio mode from visitor walker mode; set `orbitTarget` when Orbit is chosen | Test 5 passes; Orbit keeps the room in view |
| P0-4 | Movement keys dead after using a dropdown | W moves after changing language/building/place | `useLccWalker.ts isTypingTarget`, `Viewer.tsx` selects | Narrow to text entry; blur selects on change | Test 3 passes |

### P1: important functionality and stability

| # | Problem | Expected | Files | Suggested implementation | Acceptance |
|---|---|---|---|---|---|
| P1-1 | Quality downgrade reloads under the visitor; collision gap; fov/orbit reset | No mid-visit reload in Walk, or no fall during it; view unchanged | `useSceneManager.ts`, `lccConfig.ts`, `useLccWalker.ts` | Defer downgrade to the next switch, or hold Walk in no-gravity until collision answers; keep fov/orbit on same-space reload | Test 6 passes with a forced downgrade |
| P1-2 | Stale FPS monitor can reload the previous space | A switch can never send you back | `useSceneManager.ts` `load()` | `fpsMonitor.current = null` at the start of `load()` | Unit test with a fake monitor; test 7 |
| P1-3 | Floor snap from 8 m above; snaps before collision is loaded | Camera keeps the start view's floor | `useLccWalker.ts reset/dropToFloor`, `collision.ts` | Probe from spawn height + step; retry once collision answers | Instrumented log shows spawn height kept on cold and cached loads |
| P1-4 | Choosing Walk doesn't snap; fall recovery uses stale ground | Walk starts on the floor under you | `App.tsx` aerial effect, `useLccWalker.ts` | Snap on entering Walk and set `safeGround` | Browser test: flight to a mezzanine, choose Walk, no teleport |
| P1-5 | Walk mode silently resets on every switch | Visitor knows how to walk again, or Walk persists | `App.tsx:270`, `navMode.ts` | Owner decision (§6.1); at least a hint | Owner sign-off |
| P1-6 | No WebGL context-loss handling | A message and a one-tap reload, enquiry still reachable | `App.tsx` | Listen for `webglcontextlost` on the canvas | `WEBGL_lose_context` test in browser |
| P1-7 | Viewer has no automated movement/camera tests | Regressions caught before release | `test/browser`, `test/critical` | Add tests 1–13 with the tier downgrade pinned off | Suite green on this PC's GPU |
| P1-8 | Production path untested: real R2 keys, IIS, split hosts, backup to bucket, off-machine restore | One staging run passes end to end | `storage-s3.js`, `deploy/*` | Write IIS (ARR/URL Rewrite) rules; run `STUDIO_STAGING_ACCEPTANCE` on the real stack | Staging acceptance report signed |
| P1-9 | Delete a space; cancel an upload | Both exist and clean up storage | `routes/scenes.js`, `upload.ts`, `Uploader.tsx` | Scene DELETE with published-snapshot rules; AbortController + staging removal | API + browser tests |

### P2: performance and usability

| # | Problem | Expected | Files | Suggested implementation | Acceptance |
|---|---|---|---|---|---|
| P2-1 | Idle drift in Walk (if measurement confirms) | Camera still when no input | `useLccWalker.ts resolve` | Skip gravity when grounded and idle; ignore small sideways push-out | 30 s still test: < 1 cm movement |
| P2-2 | Look-drag can stick | Mouse move without a button never turns the view | `useLccWalker.ts onMouseMove` | `if (e.buttons === 0) letGo()` | Browser test 4 |
| P2-3 | Empty-path track latches `flying` | Never | `useCameraDirector.ts`, `migrate.js` | `onDone(false)` on empty; drop empty tracks | Unit test |
| P2-4 | Studio "Feel" settings never saved | Author's eye level/near clip reach visitors, or the UI says it's session-only | `sceneDoc.ts`, `SceneInspector.tsx` | Save to `spawn.eyeHeight`/`camera.near` with defaults on load (rule 2) | API round-trip test |
| P2-5 | Full-rate rendering when idle | Lower power on the start screen and when still | `App.tsx` Canvas | `frameloop="demand"` with invalidation from walker/director/SDK streaming, if the SDK allows (ask XGRIDS) | Measured power/fps |
| P2-6 | First frame on low-end 4G unmeasured; API proxies all scan bytes | < 5 s first frame | `useSceneManager.ts`, asset delivery | Measure, then CDN with revocation | Field measurement |
| P2-7 | Abandoned held uploads never expire on their own | Cleanup without an admin | `routes/storage.js` | Scheduled idle removal (e.g. 7 days) | API test with time travel |

### P3: improvements and optional

- Scan replacement for an existing space (keep hotspots, re-check positions).
- Structured logs with levels and rotation.
- Multi-process safety (shared locks or document store) before running more than one API process.
- Move the remaining stores to PostgreSQL one at a time.
- VR mode (needs a headset; `CLAUDE.md` Next up 2b).

---

## 8. Final verdict

**NEEDS BUG FIXES BEFORE REAL-WORLD TESTING.**

The back end is ready for staging. The viewer is not ready to put in front of real visitors: P0-1 to P0-4 are hit in normal use (the guided tour, phones, the language picker, the studio Preview), and P1-1 to P1-4 explain the intermittent "reload fixes it" reports. None needs a redesign: each fix is small and local to the files named. After P0 and P1-1 to P1-4 are fixed and the movement/camera browser tests exist and pass on a real GPU and a real phone, the platform is ready for real-world testing on a staging stack (P1-8).
