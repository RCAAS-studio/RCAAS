# RCAAS production stabilization and backward compatibility report

18 December 2026. Covers the release eb3129a → 7e69dc4 (PR #1) and the fixes committed on `main` after it. Nothing was deployed, no production setting was changed and no production data was read beyond public, signed-out GET requests.

## 1. Executive summary

- **Production is running a mixed release.** The API is the new backend; the web front end is still the build from before the release. Every symptom that differs between rcaas.tech and a local build of `main` should be judged after the front end is rebuilt. Deploying the API before the web is required (section 4.3).
- **The Basera picture report was not reproduced.** Every gallery picture and every Basera track picture answers 200 with a real JPEG on all three hosts. Basera's published documents have the same shape as Chilancho's, which the report says works. The exact page, URL or screenshot is needed to go further (manual test M1).
- **Old documents still work with the new code.** A new test writes projects, spaces and published snapshots in the shape eb3129a wrote them. It confirms they list, show their pictures, open and save without losing unknown fields, and that publishing again leaves older snapshots byte for byte.
- **Design work from the additional requirements is in:** one navigation bar shared by rcaas.tech and the tours pages; no more XGRIDS viewer links or promotional text on public pages (they open the RCAAS-hosted Chilancho tour); a race in a phone browser test fixed without loosening it.
- **No P0 found in the code.** One P1 remains, and it is operational: the old front end is live. Rebuilding the web clears it.
- **Pushing `main` deploys only the GitHub Pages marketing copy.** It does not touch the Studio, the tours or the API (section 9).

## 2. Production as found (public GET requests only)

| Check | Result |
|---|---|
| `https://studio.rcaas.tech/api/health` | `{"ok":true}`, so the API runs with `NODE_ENV=production` (on 3 December it answered with its pid and folder) |
| `/api/gallery/projects` | the new contract: includes `coverPos`. `baseras` has 8 spaces, none pending, cover `baseras-banquet-hall`; `chilancho-stupa` has 1 space |
| `https://tours.rcaas.tech/` HTML | **old build**: no "Find a project" search (`tg-search`), which the new landing page renders once there are two or more projects |
| Gallery pictures (9) and Basera track pictures (16) | 200 `image/jpeg` with JPEG magic bytes, on the tours, studio and api hosts |
| Published Basera and Chilancho documents | same shape: no `thumb` field, pictures stored inside tracks (legacy inline data URLs) and served as links |
| Cloudflare on `…/thumb.jpg` | `cf-cache-status: HIT`, `Cache-Control: public, max-age=86400`, `Age` about 6.5 h. The current code sends `public, no-cache`, so this copy predates the API update or comes from a Cloudflare rule. The links carry `?v=<published version>`, so a republish gets a new URL. JSON answers are not cached (`DYNAMIC`) |

## 3. Issue register

Status categories follow section 28 of the brief: **L** fixed and verified locally, **CI** to be verified through CI, **M** needs manual production testing, **B** deployment blocker, **D** deferred or the owner's decision.

| ID | Sev. | Area | Finding | Evidence | Action | Status |
|---|---|---|---|---|---|---|
| R1 | P1 | Deployment | Production web is the pre-release build on the new API | `/t` HTML lacks `tg-search`; API has `coverPos` | Rebuild and restart the web after the API (section 10) | B, M |
| R2 | P1 | CI | `main` CI failed at "Run npm run test:e2e" on the 7e69dc4 push; the identical tree passed on its PR run (29bd9c1) | public Actions API; job logs need a GitHub sign-in | Found and fixed a real race in the phone multi-select studio test (it read the hotspots before the fixture seeded them; now waits for exactly the three). The carousel test named in §25 passed in every local run (desktop and phone, 32 of 32 repeats) | L, CI |
| R3 | P2 | Pictures | Basera pictures reported missing | Not reproducible from public endpoints (section 2) | Legacy-shape regression test added; mutation check: removing track pictures from the picture lookup makes it fail | M (M1) |
| R4 | P2 | Public site | "Open in the XGRIDS viewer" links and copy on the home, Platform, case study, industry and Visual Storytelling pages (§22) | source search | Open the RCAAS tour (`https://tours.rcaas.tech/chilancho-stupa`, live with one space); CSP no longer allows `lcc-viewer.xgrids.com`. Hardware (Lixel K1) and SDK attributions kept | L |
| R5 | P2 | Public site | The tours pages had their own bar, different from rcaas.tech's (§21) | screenshots before and after (kept local) | One shared bar (`PublicNav` around the marketing `Header`); links resolve to rcaas.tech on the tours host | L |
| R6 | P2 | Secrets | Rotating `EMBED_TOKEN_SECRET` breaks every embed code pasted on a client's own site; rotating `SESSION_SECRET` signs everyone out and breaks conversion pixels | `server/src/pastedKeys.js`, `server/test/pastedKeys.test.js` | Keep the old values in `EMBED_TOKEN_SECRET_PREVIOUS` / `SESSION_SECRET_PREVIOUS` (already supported). A production setting: not changed | D (owner) |
| R7 | P3 | Deployment | A new front end on the old API cannot save track pictures (`POST /api/scenes/:id/track-preview` is new) | code comparison | Deploy the API first | B (ordering) |
| R8 | P3 | Caching | Day-long Cloudflare copies of picture URLs that the current code marks `no-cache` | section 2 | Check Cloudflare cache rules for `/api/*`; never add a blanket cache rule for assets (draft privacy and unpublish depend on it) | D (owner) |
| R9 | P3 | Repository | 30 Studio screenshots in the public repo (`docs/studio/screenshots/`) show real Basera imagery (already public on its tour) and the Madan Ashrit project name; a synthetic account, no emails or secrets | `git ls-files` | Not deleted. Keep or remove: the owner's call (history keeps them either way) | D (owner) |
| R10 | P3 | Tests | "Encountered a script tag" warning, 4 times per browser run | present on the baseline before any change | Not changed | D |
| R11 | P3 | Tests | On Windows, Playwright kills its test server without cleanup, leaving `qa-bug-hunt/.browser-fixture-*` copies | known since 10 December | This session's copies removed by hand (junctions unlinked first) | D |

**§24 unfinished-work audit.** No `TODO` or `FIXME` in `src/` or `server/src/`. The remaining `[[TBI]]`/`[[TBC]]` markers are on noindex drafts (Privacy, Terms) and in About and Contact fields that wait for the owner. The postbuild gate (`scripts/check-placeholders.mjs`) refuses any marker on an indexable page, and passed (40 indexable of 52 pages). The `[scene]`, `[tier]` and `[walker]` console lines are deliberate diagnostics. Nothing was changed on the strength of this audit.

## 4. Backward compatibility report

### 4.1 Documents (Phase C)

`server/test/legacy-documents.test.js` builds a disposable data folder in the eb3129a shape: two projects; eight published spaces with v1 and v2 snapshots; one space whose scan file is missing; one with no tracks; one unpublished draft; unknown fields on projects and spaces; scans with no catalog record. Against the current API it confirms:

- the project gallery keeps the space order, marks only the missing scan pending, picks the cover from an open space, and keeps every old key;
- picture bytes come from the newest snapshot; the old flat list keeps its keys;
- published picture links work, unknown fields survive, a legacy scan reads anonymously and a draft-only scan does not;
- a save keeps unknown fields and adds no picture field; publishing creates v3 and leaves `@1` and `@2` byte-identical; changing a project's status keeps its unknown fields.

No migration rewrites a stored document; unknown fields are kept, not discarded.

### 4.2 Authentication and signed links (Phase D)

| Secret rotated | Effect | Mitigation already in the code |
|---|---|---|
| `SESSION_SECRET` | every session ends (expected); conversion pixels on clients' thank-you pages stop counting | `SESSION_SECRET_PREVIOUS` keeps old pixels valid (sessions still end) |
| `EMBED_TOKEN_SECRET` | every embed code pasted on a client's own site is refused (our own pages need no key) | `EMBED_TOKEN_SECRET_PREVIOUS` |
| `EDITOR_PASSWORD` | the team sign-up code changes; the shared team sign-in is off in production | none needed |

Accounts are in PostgreSQL (4 users); nothing in this change touches them or their table.

### 4.3 Front end and API versions (Phase K)

| Front end | API | Result |
|---|---|---|
| old | old | the release before eb3129a → 7e69dc4: works |
| old | new | **current production.** Works: the list contract keeps every eb3129a field; the old studio's inline track pictures are still accepted |
| new | old | **breaks track-picture saves** (new endpoint). Never deploy in this order |
| new | new | the target; covered by every suite in section 5 |

### 4.4 Document store and asset driver

| Store × driver | Covered by |
|---|---|
| files × local | `npm test` (api.test.js), production's setting |
| files × S3 (fake) | `npm test` (api-s3.test.js) |
| PostgreSQL documents × local / S3 | `API_TEST_DOCUMENT_STORE=postgres` run (section 5) and the CI postgres matrix |

Production stays on `DOCUMENT_STORE=files`, `ASSET_DRIVER=local`. No PostgreSQL document migration and no R2 migration are part of this release.

## 5. Test report

| Check | Result |
|---|---|
| `npx tsc --noEmit` | pass |
| `npm run lint` | 0 errors, 6 known warnings |
| `npm test`, client | 127 of 127 |
| `npm test`, API (disk and fake S3) | 253 passed, 13 skipped (PostgreSQL-only without a database) |
| API suites on a throwaway PostgreSQL 18, files store | 265 passed, 1 skipped (runs only in the S3 copy) |
| Same, PostgreSQL document store | 265 passed, 1 skipped |
| `npm run build` with the placeholder gate | pass; 40 indexable of 52 pages, no placeholders |
| Build with the live host settings, driven by Host header | tours host: every nav link → `https://rcaas.tech/…`, Live tours → tours; `rcaas.tech/gallery` and `/t/baseras` → one 307 to tours; `rcaas.tech/studio` → one 307 to the studio host; studio `/login` 200 |
| Full Playwright suite (desktop 1280 px and phone 390 px) | 151 passed, 1 skipped (fixture-only) |
| New browser test: shared nav on `/t` and `/t/<project>` | logo, panels, phone Menu and Escape, current page, scroll fold, back to rcaas.tech |
| Overflow sweep at 360 and 1024 px (`/`, services, work, platform, contact, `/t`, a project page, `/login`) | no horizontal overflow, no page errors |
| `npm audit` (root and server) | 0 vulnerabilities |

**Viewports.** The automated suites run at 1280×720 and 390×844 (Playwright's two projects). 1920, 1440, 1024 and 360 px were checked by screenshot and overflow sweep, not by the full suites. **Not run:** Firefox and WebKit, the critical real-browser runner with a real GPU, a real phone.

**Phases E to J** (Studio projects, editor, uploads, tours, performance, client websites) were covered by the existing suites only. This change does not touch upload, editor or website code. The 163 MiB resumed upload was last run locally on 17 December (continuation report), not again here.

## 6. Performance report

- The tours pages now load the marketing stylesheet for the shared bar: 150.5 KB, 23.4 KB gzipped, cached after the first visit. They also load the `Header` component and the planner dialog's code.
- The tours landing and project pages scroll the window instead of a fixed inner box, so the browser's own scrolling is used.
- Nothing else in the rendering path changed. First-frame and frame-rate measurements on a low-end phone were not taken (Next up item 3 in CLAUDE.md).

## 7. Changed files

| File | Change |
|---|---|
| `src/features/marketing/components/PublicNav.tsx` (new) | the shared public bar for the tours pages |
| `src/features/marketing/components/Header.tsx` | optional `hrefFor`, so the same bar can link to another host |
| `src/lib/hosts.ts` | `mainHref`: rcaas.tech links from the tours host |
| `src/app/t/page.tsx`, `src/app/t/tours.css` | landing page uses the shared bar; scrolls the window |
| `src/app/t/[property]/page.tsx`, `hub.css` | project page uses the shared bar above its own row |
| `content/work/chilancho-stupa-digital-heritage.ts`, `content/industries/heritage-culture.ts`, `content/work/basera-boutique-hotel-3d-experience.ts` | tour links on tours.rcaas.tech instead of the XGRIDS viewer or `/t/` |
| `home/data.ts`, `home/components/LiveExperienceSection.tsx`, `pages/PlatformPage.tsx`, `pages/CaseStudyPage.tsx`, `pages/IndustryPage.tsx`, `pages/VisualStorytellingPage.tsx`, `components/StorytellingShowcase.tsx`, `data/registerReview.ts` | XGRIDS viewer wording and links replaced with the RCAAS tour |
| `next.config.mts` | CSP `frame-src` no longer lists the XGRIDS viewer |
| `server/scripts/compare-gallery.js` (new) | read-only structural gallery comparison |
| `server/test/compare-gallery.test.js`, `server/test/legacy-documents.test.js` (new) | tests |
| `test/browser/studio.spec.ts` | multi-select test waits for its seeded hotspots |
| `test/browser/public-client.spec.ts`, `scripts/browser-test-server.mjs` | shared-nav test and its synthetic project |
| `CLAUDE.md`, this report | status |

No dependency was added, no stored data format changed, no migration was added or edited.

## 8. Data integrity procedure (Phase M, read-only)

`server/scripts/compare-gallery.js` compares saved gallery answers by structure: projects, spaces and their order, covers, published versions, whether each space has a picture, and pending flags. It ignores formatting and the `?v=` part of picture links. It accepts the project list or the older flat list, unwraps PowerShell's `{"value":[…]}`, and reports a file cut by `ConvertTo-Json`'s depth limit (values like `@{id=…}`) as unreadable rather than as lost spaces. It exits 1 if a project, space, cover or picture was lost, and 2 if a file is unreadable.

Run on the VPS. Each line stands alone and changes nothing. The script uses only Node's standard library, so it can be extracted from `origin/main` without touching the checkout (`cmd` writes the bytes unchanged, where a PowerShell 5.1 pipe would re-encode them):

```powershell
git -C 'C:\Users\Administrator\Desktop\RCAAS' fetch origin main
```
```powershell
cmd /c "git -C C:\Users\Administrator\Desktop\RCAAS show origin/main:server/scripts/compare-gallery.js > C:\RCAAS-secure-backups\compare-gallery.mjs"
```
```powershell
node 'C:\RCAAS-secure-backups\compare-gallery.mjs' 'C:\RCAAS-secure-backups\pre-release-20261218-173408\gallery-before.json' 'C:\RCAAS-secure-backups\pre-release-20261218-173408\gallery-after-relocation.json' 'C:\RCAAS-secure-backups\pre-release-20261218-173408\gallery-new-backend.json'
```
```powershell
curl.exe -s http://127.0.0.1:4000/api/gallery/projects -o 'C:\RCAAS-secure-backups\gallery-now.json'
```
```powershell
node 'C:\RCAAS-secure-backups\compare-gallery.mjs' 'C:\RCAAS-secure-backups\pre-release-20261218-173408\gallery-before.json' 'C:\RCAAS-secure-backups\gallery-now.json'
```

If `gallery-before.json` is reported as cut, it was saved through `ConvertTo-Json` with too small a depth; the `curl.exe` form saves the raw answer and avoids that. Read-only storage check (lists, deletes nothing):

```powershell
npm --prefix 'C:\Users\Administrator\Desktop\RCAAS\server' run storage:inventory
```

**Front-end build version, separately from the checkout:**

```powershell
Get-Item -LiteralPath 'C:\Users\Administrator\Desktop\RCAAS\.next\BUILD_ID' | Select-Object LastWriteTime
```
```powershell
git -C 'C:\Users\Administrator\Desktop\RCAAS' log -1 --format='%H %ci'
```
```powershell
(Invoke-WebRequest -UseBasicParsing 'https://tours.rcaas.tech/').Content -match 'class="snav'
```

`True` on the last line means the shared bar from this release is being served. `False` means an older front end is still running, whatever the checkout says. A `BUILD_ID` older than the checkout's last commit also means the build predates the code.

## 9. What pushing `main` does

`.github/workflows/nextjs.yml` runs on every push to `main`: lint, types, tests, the build and the browser suite; the PostgreSQL matrix; the Windows deployment checks; and a static export. Its only deploy job publishes the static marketing copy to **GitHub Pages**. Nothing in the repository deploys to the VPS: the Studio, the tours and the API change only when someone pulls and restarts them there.

## 10. Windows Server deployment plan (for the owner; not run)

API first, then the web. No PostgreSQL document migration, no R2 migration, no setting changes. Every line runs on its own in an elevated Windows PowerShell on the VPS. The paths follow `deploy/DOCUMENTS.md`: the checkout at `C:\Users\Administrator\Desktop\RCAAS`, tasks `RCAAS-Backend` and `RCAAS-Frontend`, `DATA_DIR=C:\RCAAS\data`. Choose a quiet hour: the build uses most of a 2 vCPU / 4 GB machine for several minutes.

**Before (read-only):**

```powershell
Get-ScheduledTask -TaskName 'RCAAS-Backend','RCAAS-Frontend' | Select-Object TaskName,State
```
```powershell
git -C 'C:\Users\Administrator\Desktop\RCAAS' status --porcelain
```
```powershell
git -C 'C:\Users\Administrator\Desktop\RCAAS' rev-parse HEAD | Set-Content -LiteralPath 'C:\RCAAS-backups\release-before-sha.txt'
```
```powershell
Get-Volume -DriveLetter C | Select-Object SizeRemaining; Get-CimInstance Win32_OperatingSystem | Select-Object FreePhysicalMemory
```
```powershell
(Export-ScheduledTask -TaskName 'RCAAS-Frontend') -split "`n" | Select-String '<(Command|Arguments|WorkingDirectory)>'
```
```powershell
Get-ChildItem -LiteralPath 'C:\Users\Administrator\Desktop\RCAAS' -Force -Filter '.env*' | Select-Object Name
```

`git status --porcelain` must print nothing, or only files you know about. Stop and investigate otherwise: the pull must be a fast-forward of a clean tree. The last two show how the web task starts and which `.env*` files the build will read. `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_STUDIO_URL`, `NEXT_PUBLIC_TOURS_URL` and `NEXT_PUBLIC_API_URL` are fixed at build time, so they must be in one of those files (or the build shell) with their live values.

**Backup and baseline:**

```powershell
npm --prefix 'C:\Users\Administrator\Desktop\RCAAS\server' run backup
```
```powershell
curl.exe -s http://127.0.0.1:4000/api/gallery/projects -o 'C:\RCAAS-backups\gallery-before-deploy.json'
```

**Code:**

```powershell
git -C 'C:\Users\Administrator\Desktop\RCAAS' pull --ff-only origin main
```
```powershell
git -C 'C:\Users\Administrator\Desktop\RCAAS' diff --stat (Get-Content -LiteralPath 'C:\RCAAS-backups\release-before-sha.txt') HEAD -- package-lock.json server/package-lock.json
```

If the second line lists a lock file, stop both tasks before running `npm ci` in the root and in `server`. If it lists nothing, skip `npm ci`.

**API (first):**

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'C:\RCAAS\ops\Backend-Task.ps1' -Action Stop
```
```powershell
Start-ScheduledTask -TaskName 'RCAAS-Backend'
```
```powershell
Start-Sleep 5; Invoke-RestMethod http://127.0.0.1:4000/api/health
```

**Web (build beside the live one, then swap):**

```powershell
Set-Location 'C:\Users\Administrator\Desktop\RCAAS'; $env:NEXT_DIST_DIR = '.next-new'; $env:NODE_OPTIONS = '--max-old-space-size=2048'; npm run build; Remove-Item Env:NEXT_DIST_DIR, Env:NODE_OPTIONS
```

The build must end with `check-placeholders: … no unresolved placeholders.` If it fails, the live site is untouched: delete `.next-new` and stop here.

```powershell
Stop-ScheduledTask -TaskName 'RCAAS-Frontend'
```
```powershell
Get-NetTCPConnection -State Listen -LocalPort 3000 -ErrorAction SilentlyContinue | ForEach-Object { Get-CimInstance Win32_Process -Filter "ProcessId=$($_.OwningProcess)" | Select-Object ProcessId,CommandLine }
```

If this lists a process, confirm it is this checkout's `next start` before stopping it with `Stop-Process -Id <pid>`, then run the line again until it prints nothing.

```powershell
Rename-Item -LiteralPath 'C:\Users\Administrator\Desktop\RCAAS\.next' -NewName '.next-previous'
```
```powershell
Rename-Item -LiteralPath 'C:\Users\Administrator\Desktop\RCAAS\.next-new' -NewName '.next'
```
```powershell
Start-ScheduledTask -TaskName 'RCAAS-Frontend'
```

**Verify:**

```powershell
Start-Sleep 10; (Invoke-WebRequest -UseBasicParsing 'https://tours.rcaas.tech/').Content -match 'class="snav'
```
```powershell
curl.exe -s http://127.0.0.1:4000/api/gallery/projects -o 'C:\RCAAS-backups\gallery-after-deploy.json'
```
```powershell
node 'C:\Users\Administrator\Desktop\RCAAS\server\scripts\compare-gallery.js' 'C:\RCAAS-backups\gallery-before-deploy.json' 'C:\RCAAS-backups\gallery-after-deploy.json'
```
```powershell
foreach ($u in 'https://rcaas.tech/','https://rcaas.tech/gallery','https://studio.rcaas.tech/login','https://tours.rcaas.tech/baseras','https://tours.rcaas.tech/chilancho-stupa') { curl.exe -s -o NUL -w "$u %{http_code} %{redirect_url}`n" $u }
```

Expected: `True`; "no structural change"; 200 for the pages and one 307 for `/gallery` to `https://tours.rcaas.tech/`. Then run the manual tests in section 11.

**Rollback (web):**

```powershell
Stop-ScheduledTask -TaskName 'RCAAS-Frontend'
```
```powershell
Rename-Item -LiteralPath 'C:\Users\Administrator\Desktop\RCAAS\.next' -NewName '.next-failed'
```
```powershell
Rename-Item -LiteralPath 'C:\Users\Administrator\Desktop\RCAAS\.next-previous' -NewName '.next'
```
```powershell
Start-ScheduledTask -TaskName 'RCAAS-Frontend'
```

**Rollback (code and API), only if the API misbehaves:**

```powershell
git -C 'C:\Users\Administrator\Desktop\RCAAS' checkout --detach (Get-Content -LiteralPath 'C:\RCAAS-backups\release-before-sha.txt')
```
```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File 'C:\RCAAS\ops\Backend-Task.ps1' -Action Stop
```
```powershell
Start-ScheduledTask -TaskName 'RCAAS-Backend'
```

This release changes no stored data, so a rollback needs no data restore. Restore from the backup only if data damage is found, following `deploy/README.md` section "recovery". Later, `git -C … checkout main` returns the checkout to the branch. Once the new web has run well for a few days, delete `.next-previous`.

## 11. Remaining manual tests (production, after deploy)

Use only the owner account for signed-in checks. Use synthetic accounts for other roles.

| # | Test |
|---|---|
| M1 | Where exactly do Basera pictures fail to show? Open the tours landing page, `https://tours.rcaas.tech/baseras`, the Studio's Projects page and Basera's project home, with the browser's cache disabled. Note any image that fails, with its URL |
| M2 | Owner sign-in on studio.rcaas.tech, open Basera, open the editor on one space, leave without saving |
| M3 | Tours landing and Basera project page on a phone: the shared bar's Menu opens and closes; the logo goes to rcaas.tech |
| M4 | rcaas.tech home: the live demo's "open the full tour" link opens the Chilancho tour on tours.rcaas.tech |
| M5 | A client's pasted embed code still loads the tour on their site (no secret was rotated) |
| M6 | One new camera track saved in a throwaway space, then the space deleted: checks the track-picture endpoint through IIS and Cloudflare |
| M7 | `/api/health` from the uptime monitor; the API and web tasks survive a VPS reboot |

## 12. Final acceptance (section 28)

| Category | Items |
|---|---|
| Fixed and verified locally | R2 (test race), R4, R5; legacy-document compatibility; gallery comparison tool; every check in section 5 |
| Verified through CI | pending the push of this commit; see the Actions run for it |
| Needs manual production testing | R1 after the deploy, R3/M1, M2 to M7 |
| Deployment blockers | the old front end must be rebuilt (R1); the API must be deployed before the web (R7) |
| Deferred or the owner's decision | R6 (secret rotation settings), R8 (Cloudflare cache rules), R9 (screenshots in the public repo), R10, R11; Firefox/WebKit and a real phone and GPU |

After this, feature freeze (section 29): only fixes found by the tests in section 11.
