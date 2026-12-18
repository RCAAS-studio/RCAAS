# RCAAS Studio, Editor, Projects and Viewer Refinement: 18 December 2026

Branch `feature/studio-experience-refinement`, made from `release/rcaas-production` at `ba97257`. **Nothing is committed, pushed, merged or deployed.** The release branch and `main` are untouched.

Status words used throughout:

| Status | Meaning |
|---|---|
| **Implemented and verified** | Changed, and checked by an automated test and/or in a real browser against a throwaway API with real scans |
| **Implemented, not fully verified** | Changed and checked locally, but some part needs a device, production or data this PC doesn't have |
| **Already present, unchanged** | The brief asked for it; it already worked, and was checked rather than rebuilt |
| **Deferred** | Not done this pass, on purpose (reason given) |
| **Blocked** | Needs something outside this machine (a phone, the VPS, R2, PostgreSQL, a headset) |

## 1. Executive summary

Most of what the brief asks for already existed from the 17 December continuation: visitor hotspot overlap control, the loading screen with real progress, the quality picker, 360 photo upload, upload resume, account menus on every studio page. Those were checked, not rebuilt.

Inspection found two real P1 defects, both now fixed and covered by tests:

1. **A space could not be saved after adding a camera track.** Every save failed with "Not saved", because the studio sent each track picture with a broken content type and the API refused it. A camera track's first frame is a space's picture on studio cards, the tours page and link previews. So since 17 December, no new space could get a picture anywhere. It was a one-line bug in the shared request helper.
2. **Walk mode slid on its own.** A visitor standing still on a real scan drifted 3–12 cm every second. Now 0.000 m, measured on the Basera lobby and the Madan lab.

Editor usability had one serious layout fault. At 1280 and 1024 px wide, the account menu (and so Log out) was pushed off-screen, and the project name appeared twice. The top bar was regrouped and now fits from 1024 to 2560 px. Hotspot cards in the editor no longer pile over the room. The empty camera-track strip now explains what a track is for. The keyboard hints moved out of the 3D view.

The Projects page, Project home and tours landing now make publication state and missing pictures obvious, rather than showing blank areas.

All automated suites pass: types, lint, 121 client tests, 240 API tests, the production build, 49 Studio and viewer browser tests, and the 3 critical real-browser workflows. Nothing was tested on a physical phone, on production, on R2 or on PostgreSQL.

## 2. Existing features verified (already present, unchanged)

| Feature | How it was checked |
|---|---|
| Visitor hotspots: small lens, a label only for the aimed marker, overlap suppression | Real Basera lobby tour in Chrome (GPU): 2 markers shown, 1 named; browser suite |
| Loading screen with real percentage, then start screen | Real lobby: "LOADING THE SPACE 77%", start screen ready in ~8.7 s on localhost |
| Mode rail Viewpoints / Walk / Fly / Orbit (keys 1–4) | Real lobby; Viewpoints idle drift 0.000 m |
| Idle drawing (battery and heat) | Browser suite: 182 frames/s active, 25.3 idle, any input restores full rate |
| WebGL context loss says so, with Reload | Browser suite |
| 360 photo upload and its checks | Real Studio UI against the throwaway API: a 4096×2048 photo uploaded and opened in the editor; a 1600×1200 photo refused with "flat.jpg is 1600 × 1200. A 360 photo is twice as wide as it is tall (equirectangular)…" |
| Login, session persistence, tampered session, logout | Critical runtime test (real API, production build) |
| Editor undo/redo, save, publish, earlier published snapshot unchanged, anonymous tour | Critical runtime test with the real Basera lobby capture |
| Website draft survives a failed save; published copy isolated | Critical runtime test |
| Projects grouped on the public tours page (`/api/gallery/projects`) | Throwaway API: Basera's spaces listed under one project card |
| Account menu (Profile, Settings, Log out) on studio pages | Screenshots at 1440, 1024, 390 and 360 px |
| Quality picker in the tour and editor | Present; covered by `viewer-quality` unit tests. **Not** re-checked on screen this session |
| Upload resume after reload | Unit tests (`upload-resume.test.mjs`); not re-run by hand |

## 3. Problems reproduced

| # | Priority | Problem | Evidence |
|---|---|---|---|
| 1 | P1 | Saving a space after adding a camera track always failed ("Not saved") | `POST /api/scenes/basera-lobby/track-preview` → 400 "Choose a JPEG, PNG or WebP preview…"; the request header was `content-type: application/json, image/jpeg` (26,765-byte JPEG body, correct bytes) |
| 2 | P1 | Walk mode drifted with no input | Real lobby scan: 0.035–0.121 m horizontal per second, for 10 s and more, after switching to Walk, after W and after A |
| 3 | P1 | Editor top bar overflowed: account menu and Log out off-screen at 1280 and 1024 px; project name shown twice (breadcrumb and brand box) | `before-editor-1280`, `before-editor-1024`; element positions measured |
| 4 | P1 | Editor hotspot cards piled over each other and the room (the nearest three always showed a card) | `before-editor-1440` |
| 5 | P2 | Empty camera-track strip took ~90 px and didn't say what tracks are for; the hint strip floated over the scene | `before-editor-1440` |
| 6 | P2 | Projects page on a phone clipped the account; cards gave no publication state or picture | `before-studio-390`, `before-studio-1440` |
| 7 | P2 | Project home: a missing space picture was unexplained; drafts showed "0 visits"; no link to the public project page | `before-project-1440` |
| 8 | P3 | Tours landing: a featured project without a cover had no picture tile | `before-tours-1440` |
| 9 | P3 | A 360 photo's Scene panel offered Walk/Fly/Orbit and walking "Feel" controls that do nothing there | `after-pano-editor` (taken before that fix) |
| 10 | P3 | Hotspots without a name showed as a blank row in the hierarchy | Editor tree |

## 4. Improvements implemented

| # | Change | Status |
|---|---|---|
| 1 | **Track picture upload fixed.** `src/lib/api.ts request()` now sets its default content type in lower case, so the caller's type replaces it instead of being joined to it. Other raw uploads (logo, favicon, site photos, event attachments) had the same joined header but their routes accept any type, so they already worked | **Implemented and verified**: new test fails on the old code with the browser's exact header; real editor: track added, saved ("All changes saved"), published, picture shown on the studio card and `/t` |
| 2 | **Idle Walk slide fixed.** `collision.ts groundPush`: a push out of walkable ground (up to 45°) is made straight up, enough to clear the same plane; walls and steeper surfaces keep their full push. `useLccWalker.ts` applies it and marks the walker grounded | **Implemented, not fully verified**: unit test; 0.000 m idle drift on two real scans, W/A still move. Not tried on a phone, stairs or a ramp |
| 3 | **Editor top bar regrouped:** breadcrumb · tools (undo/redo, measure, phone preview, Preview) · save state, Save, Publish · Quality, theme, account. The duplicate brand box was removed from the bar (Look → Brand still edits the tour brand). The save-state words hide below 1280 px but stay readable by screen readers (`aria-live="polite"`). Quality now shows from 1180 px | **Implemented and verified** at 1024, 1100, 1180, 1200, 1279, 1280, 1366, 1440, 1920 and 2560 px: nothing off-screen, account 12 px from the edge |
| 4 | **Hierarchy toggle below 1100 px:** a button (`aria-pressed`) opens the tree over the view | **Implemented and verified** at 1024 px: tree opened, hotspot selected, inspector and gizmo shown |
| 5 | **Editor hotspot cards** only on hover, selection or "reveal"; every ring stays clickable and the tree still lists every hotspot; unnamed ones read "Untitled text" etc. No hotspot coordinates or destinations changed | **Implemented and verified** visually; tested with 4 hotspots only |
| 6 | **Filmstrip and foot bar:** an empty strip is one row, "＋ Add a camera track" and that its first frame becomes the space's picture; the hint strip sits in the foot bar | **Implemented and verified** |
| 7 | **360 Scene panel** no longer shows Movement mode or Feel; scan spaces keep them | **Implemented and verified**: section lists read from the real editor for both kinds |
| 8 | **Projects page:** cover-led cards (2:1 picture or a lettered "No picture yet" tile), "N of M live" / "Not published" badge, search from four projects up (Esc clears, "N of M" status), phone header keeps the account | **Implemented and verified** at 360, 390, 768, 1440 and 2560 px, no horizontal overflow |
| 9 | **Project home:** "Open the project page ↗" once something is live; "No picture yet: publish it with a camera track" on space cards; visits only on live spaces | **Implemented and verified** at 360, 390 and 1440 px |
| 10 | **Tours landing:** lettered tile for a featured project without a cover | **Implemented, not fully verified**: the throwaway project now has a cover, so the tile was seen only before the track was added |

**Deferred, on purpose:**
- A cover picker separate from camera tracks. A product decision: today a space's picture is always its first track's first frame.
- Editor multi-select and a track timeline. Already listed in CLAUDE.md as later work.
- Further loading-screen work. It already shows real progress and handles failure.
- Booking screens and client websites. Outside this brief's focus.
- Marketing site. Untouched.

## 5. Before-and-after screenshots

Curated set as WebP in `docs/studio/screenshots/2026-12-18/`. Taken in headless Chrome (real GPU through ANGLE/D3D11) against a throwaway API and disposable copies of real Basera and Madan scans.

| What | Before | After |
|---|---|---|
| Editor, 1440 px | [before](screenshots/2026-12-18/before-editor-1440.webp) | [after](screenshots/2026-12-18/after-editor-1440.webp) |
| Editor, 1280 px (account was off-screen) | [before](screenshots/2026-12-18/before-editor-1280.webp) | [after](screenshots/2026-12-18/after-editor-1280.webp) |
| Editor, 1024 px | [before](screenshots/2026-12-18/before-editor-1024.webp) | [after](screenshots/2026-12-18/after-editor-1024.webp), [tree open](screenshots/2026-12-18/after-editor-1024-tree.webp), [hotspot selected](screenshots/2026-12-18/after-editor-1024-selected.webp) |
| 360 space in the editor | [before](screenshots/2026-12-18/before-editor-pano-1440.webp) | [after upload](screenshots/2026-12-18/after-pano-editor.webp), [upload rows](screenshots/2026-12-18/after-pano-upload-rows.webp) |
| Camera track added | — | [after](screenshots/2026-12-18/after-editor-track-added.webp) |
| Projects page, 1440 px | [before](screenshots/2026-12-18/before-studio-1440.webp) | [after](screenshots/2026-12-18/after-studio-1440.webp) |
| Projects page, phone | [before 390](screenshots/2026-12-18/before-studio-390.webp) | [after 390](screenshots/2026-12-18/after-studio-390.webp), [after 360](screenshots/2026-12-18/after-studio-360.webp) |
| Project home, 1440 px | [before](screenshots/2026-12-18/before-project-1440.webp) | [after](screenshots/2026-12-18/after-project-1440.webp) |
| Project home, 390 px | [before](screenshots/2026-12-18/before-project-390.webp) | [after](screenshots/2026-12-18/after-project-390.webp) |
| Tours landing, 1440 px | [before](screenshots/2026-12-18/before-tours-1440.webp) | [after, with the now-saved picture](screenshots/2026-12-18/after-tours-1440.webp) |
| Visitor tour started (unchanged) | [before](screenshots/2026-12-18/before-tour-started-1440.webp) | — |

The full PNG sets (21 before, 34 after, including the top bar at ten widths) are in `C:\Users\prabh\AppData\Local\Temp\claude\s\343889950296\scratchpad\env\before` and `…\env\after`. That scratch folder can be cleared by a reboot.

## 6. Files changed

18 files, +296 / −92 lines (not counting `tsconfig.json`, which Next's dev server edits; it is restored and not part of the change).

| File | Change |
|---|---|
| `src/lib/api.ts` | Default content type in lower case (the track picture fix) |
| `src/features/scene/collision.ts` | `groundPush` |
| `src/features/scene/useLccWalker.ts` | Uses `groundPush` in `resolve()` |
| `src/features/hotspots/HotspotMarkers.tsx` | Editor cards on hover, selection or reveal |
| `src/features/hotspots/hotspotLayout.ts` | Removed the now-unused `nearestIds` |
| `src/features/studio/editor/EditorTopBar.tsx` | Regrouped bar, hierarchy toggle, brand box removed |
| `src/features/studio/EditorShell.tsx` | Tree overlay state; hint strip moved into the foot bar |
| `src/features/studio/editor/SceneTree.tsx` | "Untitled <type>"; empty filmstrip row; foot bar children |
| `src/features/studio/editor/DraftControls.tsx` | Save state `aria-live`, failure style |
| `src/features/studio/editor/SceneInspector.tsx` | Movement mode and Feel hidden for 360 spaces |
| `src/features/studio/editor.css` | Top bar, hierarchy and foot bar block; Projects page block |
| `src/app/studio/page.tsx` | Cover-led cards, live badge, search |
| `src/app/studio/[property]/page.tsx` | Project page link, picture hint, visits on live spaces only |
| `src/features/studio/home.css` | Styles for the above |
| `src/app/t/page.tsx` | Featured project picture tile |
| `test/frontend-audit.test.mjs` | Track picture content-type test |
| `test/client.test.mjs` | `groundPush` test; removed the `nearestIds` test |
| `CLAUDE.md` | §4 Working entry; §5 note on the critical runner's browser |

Also added: this report and `docs/studio/screenshots/2026-12-18/` (24 WebP files, ~1 MB).

## 7. Tests executed and results

| Check | Result |
|---|---|
| `npx tsc --noEmit` | Pass |
| `npm run lint` | 0 errors, 6 warnings (the same 6 known) |
| `npm test`, client | 121 passed, 0 failed |
| `npm test`, API (file store, disk and fake S3) | 253 tests: 240 passed, 0 failed, 13 skipped (PostgreSQL; needs `API_TEST_DATABASE_URL`) |
| `npm run build` (production, with the placeholder gate) | Pass; 40 indexable of 52 pages, no unresolved placeholders |
| `PLAYWRIGHT_CHANNEL=chrome npx playwright test test/browser/studio.spec.ts test/browser/viewer.spec.ts` | 49 passed, 1 skipped (desktop and phone projects) |
| `scripts/critical-studio-runtime.mjs` with the Basera lobby capture | 3 of 3 passed (production build, disposable API; source capture integrity asserted). Run from a scratch copy whose config uses the installed Chrome, because the repo config pins Playwright's own Chromium, which isn't installed here. No repo file changed for this |
| New regression tests | `frontend-audit.test.mjs` track picture test fails on the old code with `application/json, image/jpeg`; `client.test.mjs` `groundPush` test |
| Not run | PostgreSQL suites (no database on this PC); `marketing`, `industry-solutions` and `company-polish` browser specs (marketing untouched); WebKit/Firefox critical matrix |

## 8. Measured performance

All measured on this PC: Chrome headless with the RTX GPU through ANGLE/D3D11, localhost, no network latency. **Not** representative of a phone or 4G.

| Measure | Result |
|---|---|
| Visitor tour, Basera lobby (115.6 MB LCC2): start screen ready | ~8.7 s |
| Frames per second: active / walking / idle after 3 s | 182 / 181 / 25.3 |
| Idle drift in Walk, per second | Before 0.035–0.121 m; after 0.000 m (Basera lobby and Madan lab) |
| Idle drift in Viewpoints | 0.000 m before and after |
| Camera track picture uploaded per track | 26,765 bytes (JPEG, at most 640 px wide) |
| Editor top bar | No element off-screen at any of ten widths from 1024 to 2560 px |
| Projects and project pages | No horizontal overflow at 360, 390, 768, 1440 and 2560 px |

## 9. Remaining issues

- **Local data can't confirm production project-to-asset links.** This PC's `server/src/data` holds only the `baseras` project. Its two spaces reference scans `ast_adbe8d032068` (banquet hall, 1 published version, 4 tracks) and `ast_3f0e06abad88` (lobby, draft, no tracks); neither scan is on this PC. That is expected: scans aren't in git. Nothing was deleted, renamed or moved. Running `npm run storage:inventory` on the server would list orphaned, duplicate and missing assets there.
- **A space's picture comes only from a camera track.** A space without a track shows the lettered tile everywhere. A separate cover picker would be a product decision.
- **The editor's design stops at 1024 px.** Below that it is usable but not laid out for it; the phone preview covers checking the visitor layout.
- **The critical runner's config pins Playwright's Chromium.** Install it (`npx playwright install chromium`), or keep using a scratch config (noted in CLAUDE.md §5).
- **16 old Playwright fixture copies from 8–17 December** sit in `qa-bug-hunt/` (an existing Windows cleanup problem). Left untouched; the one this session's run created was removed.
- **Unresolved content placeholders (report only):** 45 `[[TBI]]` and 21 `[[TBC]]` in 20 files under `src/`. None is on an indexable page (the build gate passes). They are the owner's content decisions.
- **Pre-existing, the owner's call:** the live API runs with `NODE_ENV` other than production (CLAUDE.md "Needs fixing"). Not touched.
- **Seeded throwaway spaces still have the default start view** (a publish warning). This is test data, not code.

## 10. Features needing physical device or production testing

| Feature | Why it needs more than this PC |
|---|---|
| Walk physics change (`groundPush`) | Phones (touch joystick), stairs, ramps near 45° and multi-floor scans; only two flat-floored scans tried |
| Track picture upload through IIS ARR and Cloudflare | Raw `image/jpeg` body of ~26 KB to a route that limits bodies to 512 KB; expected to pass, not tried live |
| Track pictures on R2 | Stored through the storage driver under the project's prefix; tried on local disk only |
| Editor top bar on real screens | Windows display scaling (125% and 150% give 1536 and 1280 CSS px); touch laptops |
| Projects page, project home and tours pages | Real phones (iOS Safari, Android Chrome) |
| 360 photos from real cameras | Only a synthetic 4096×2048 JPEG was uploaded |
| Quality and frame rate on weak laptops or phones | Headless Chrome on a desktop GPU only |
| PostgreSQL document store with these changes | No database here (the changes don't touch the server) |
| VR | Not touched; needs a headset |

## 11. Recommended commit list

Two files hold hunks for more than one commit; split them with `git add -p`. Do **not** commit `tsconfig.json`; it is restored to its committed state.

1. `fix(studio): send camera track pictures with their own content type`. Files: `src/lib/api.ts`, `test/frontend-audit.test.mjs`. Smallest and most urgent; it can ship alone.
2. `fix(viewer): stop the idle slide in Walk mode on uneven floors`. Files: `src/features/scene/collision.ts`, `src/features/scene/useLccWalker.ts`, and the `groundPush` hunks of `test/client.test.mjs`.
3. `feat(editor): hotspot cards on hover or selection, untitled names, 360 Scene panel`. Files: `src/features/hotspots/HotspotMarkers.tsx`, `src/features/hotspots/hotspotLayout.ts`, the `nearestIds` hunks of `test/client.test.mjs`, `src/features/studio/editor/SceneInspector.tsx`.
4. `feat(editor): top bar that fits from 1024 px, hierarchy toggle, foot bar`. Files: `EditorTopBar.tsx`, `EditorShell.tsx`, `SceneTree.tsx`, `DraftControls.tsx`, and the "Top bar, hierarchy and foot bar" block of `editor.css`.
5. `feat(studio): cover-led project cards, live badges, search; project home and tours hints`. Files: `src/app/studio/page.tsx`, the "Projects page" block of `editor.css`, `src/app/studio/[property]/page.tsx`, `src/features/studio/home.css`, `src/app/t/page.tsx`.
6. `docs: studio refinement report and CLAUDE.md status`. Files: `CLAUDE.md`, this report, `docs/studio/screenshots/2026-12-18/`.

Each commit ends with the attribution line the team uses.

## 12. Deployment considerations

- **Front end only.** No server code, API route, scene schema, stored data, storage key or environment setting changed, and no dependency was added. No migration.
- **The studio needs an API from `ba97257` or later.** The fixed upload calls `POST /api/scenes/:id/track-preview`, which arrived on 17 December. Deploy the front end and API together, as CLAUDE.md asks; the live API is older.
- **Hard-reload open studio tabs after deploying.** Old tabs keep the broken upload code.
- **Published tours don't change until republished** (rule 3), except for the Walk physics fix. That runs in the visitor's browser, so it applies to every tour's Walk mode once deployed. Try two or three real tours on staging first, including one with stairs or a ramp.
- **Drafts saved before this fix aren't affected.** A draft that still holds a data-URL picture uploads it on its next save.
- **Not touched:** production databases, R2 objects, the VPS, IIS, DNS, Cloudflare, real accounts, secrets, and GeoNova. All testing used a throwaway API on ports 4210/3210, with a synthetic account and disposable copies of scans. The scans' originals in Downloads were only read. Hotspot field names were corrected only in that throwaway seed data.
