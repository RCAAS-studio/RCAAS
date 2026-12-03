# Large uploads, publishing, storage cleanup and splat quality — 3 December 2026

Everything below was changed and tested on the development PC. Nothing was deployed, no
production service was restarted and no production file was deleted. The live host was probed only
with requests it rejects before any handler runs: a health check, plus bodies of 2.5 to 31 MB sent
without signing in.

## 1. Root causes

### Mantra: "request entity too large" when publishing

- **What sends it:** Publish first saves the draft (`PUT /api/scenes/:id`), and that save carries
  every camera view's picture inside the JSON as a data URL. Each picture was the whole canvas
  (e.g. 2560×1440) as a JPEG, about **300 KB**. Seven or more views take a space past 2 MB. The
  scan itself is never re-sent: publishing only refers to it by asset id.
- **What refuses it:** the API's global `express.json({ limit: '2mb' })` (`server/src/index.js`).
  The live server returns exactly `{"error":"request entity too large"}` (413, the API's own JSON
  error) for a 2.5 MB and a 4 MB body. Cloudflare, IIS and ARR all passed those bodies through.
- **Why the panel still said "No camera tracks" and "Default start view":** those checks read the
  last draft the server *accepted*. Every save with the views in it was refused, so the server
  never received the views or the start view.

### The 163 MB upload

- **Not a request-size limit.** The studio sends uploads in 8 MB chunks. A 9, 12 and 20 MB body
  each reached Node through Cloudflare, IIS and ARR. IIS refuses only at about 30 MB (its default
  `maxAllowedContentLength` of 30,000,000 bytes; a 31 MB body got IIS's own 413 page).
- **The live API is older code.** It has no `GET /api/assets/:id/finalize` route (it answered
  "Asset not found" from the file route), so it runs code from before commit 11d82ab
  (27 November). That code checks and copies the whole upload to storage inside the single
  `POST /finalize` request. On a large scan this outlasts Cloudflare's 100-second limit (or ARR's
  timeout), so the browser gets a 524/502 and the upload "fails".
- **How sure this is:** the threshold depends on the VPS's disk and R2 throughput, which fits "about
  150 MB". It is the cause the evidence supports, but I couldn't see the error in your browser. If
  it shows **524** or **502** on `/finalize`, it's confirmed.
- **Already fixed in the repository:** since 27 November, finalize answers 202 at once and runs the
  copy as a background job that the studio polls. It needs deploying.

## 2. Configuration findings

| Layer | Finding | Change needed |
|---|---|---|
| Cloudflare | Passed ≥ 31 MB bodies (plan limit is 100 MB). 100 s response timeout. | None. Security settings untouched. |
| IIS request filtering | Default ~30 MB: 31 MB refused by IIS, 20 MB passed. | None. The largest request is now a 16 MB scene save. |
| IIS ARR | Proxies to Node. When Node refuses a large body early (over ~4 MB, before reading it), ARR answers with a plain-text 500 instead of the API's message. | None needed. Optional: ARR proxy timeout ≥ 120 s. |
| Node / Express | Global JSON limit 2 MB; upload chunks 16 MB (raw, after sign-in). | Done: scene saves only, 16 MB, after sign-in. |
| Next.js | No API routes or server actions in the upload or publish path. | None. |
| R2 driver | Streams each file from disk with its length known (`storage-s3.js put`); no file is held in memory. A single PUT allows up to 5 GiB per file. Uploads are capped at 4 GiB per file and 10 GiB per package (`uploadPolicy.js`). | None. Multipart isn't needed under 4 GiB per file. |
| **API mode** | **`NODE_ENV` isn't `production` on the live API.** `/api/health` returns its pid and folder, and `/api/demo-engine` answers. | **Proposed, below; not applied.** |

**Direct-to-R2 uploads (browser to bucket) weren't added.** The chunks already stream through Node
to disk and then to R2 without loading files into memory. Direct uploads would mean presigned URLs,
bucket CORS and a second path for ownership checks. It's worth building when uploads exceed a few
GB or bandwidth through the VPS becomes the bottleneck.

## 3. Changes made

### Publishing and saving

- `PUT /api/scenes/:id` reads up to **16 MB**, only after sign-in. Every other JSON body stays at
  2 MB. Over 16 MB the reply says why ("almost always its views' pictures …").
- New view pictures are at most **640 px wide**, about 20–40 KB instead of ~300 KB. Existing
  pictures stay as they are until retaken; with the 16 MB limit, about 50 views of the old size
  still fit.
- The publish panel separates **"Must fix before publishing"** from **"Recommended (it publishes
  without them)"**:
  - **Start view:** "Stand where they should arrive, then Scene panel → Start view → Set to
    current".
  - **Camera tracks:** the warning now explains what's missing (no views in the tour bar, no
    picture in the gallery).
  - **Lighter versions:** the warning shows only when a space has neither Medium nor Low.

### Project names and storage folders

- A second project with the same name is now allowed. "Mantra" twice gives ids `mantra` and
  `mantra-2`, two separate storage folders, and both are called "Mantra" in the studio, tours,
  websites and enquiries. (Before, the second one was refused with a 409.)
- Already true since 27 November, unchanged:
  - **Storage folder:** each project gets its folder (`storagePrefix`) once, at creation. It is
    unique and never reused.
  - **Rename:** changes only the name people read. The id and the folder stay.
  - **References:** assets are found by `assetId`, never by path, so a rename can't break one.
- **Not done: ids like `mantra-2026-xxxx`.** Ids are readable slugs because they appear in tour and
  website links (`/t/mantra`). Say if you want a random part added; it only affects new projects.

### Quality versions (High, Medium, Low)

- **What the format allows:** the LCC SDK's documentation (`src/vendor/README.md`, the only source
  per CLAUDE.md rule 7) describes no decimation, splat budget or LOD control. The `.lcc2` tile
  format isn't documented. So the server **can't generate** Medium and Low from a scan without
  guessing at a proprietary format.
  - **How to get them:** export the same capture again from Lixel Studio at a lower density, then
    upload it as Medium or Low.
  - **What already helps every device:** LCC already streams by level of detail.
- **Viewer:**
  - The device's tier is decided before anything is fetched. Then it loads that tier's export,
    else the next one up, else the full scan.
  - A laptop never gets the phone export; a phone falls back to Medium, then High.
  - The console line `[tier] tier=… variant=…` names what was loaded.
- **Manual override:** Tour → Controls → **Quality** (Automatic, High, Medium, Low (faster)).
  - The choice is remembered on that device.
  - It is never auto-downgraded.
  - Changing it reloads the page, because the SDK renderer is one per page (rule 6). The tour
    reopens at the link's space.
- **Studio:** Scene panel → **Quality versions** shows High and lets you upload or remove Medium
  and Low on an existing space (before, only when the space was first created).
  - Each is a separate upload; the original scan is never touched.
  - Save to keep the change.
  - Visitors read the lighter files once the space is published, like the main scan.
- **Requirement:** Medium and Low must come from the same Lixel Studio project, so hotspots,
  collision and the floor plan line up on all three.

**What each tier changes, as implemented.** These are settings, not measurements; I had no scan and
no low-end GPU here.

| | High | Medium | Low |
|---|---|---|---|
| Scan loaded | Full scan | Medium export, else High | Low export, else Medium, else High |
| Environment stream (`useEnv`) | on | on | off |
| Canvas pixel ratio (desktop) | ≤ 1.5 | ≤ 1.25 | 1 |
| Phones/tablets | — | 0.8 MP budget | 0.5 MP budget |
| Auto choice | ≥ 8 cores and ≥ 8 GB, mouse | default | phones ≤ 4 GB / ≤ 6 cores, Save-Data |
| Measured fallback | median < 24 fps for 15 s → next tier (pixels drop at once; the next space loads lighter) | same | gives up pixel ratio |

### Storage cleanup tools

The admin **Storage** panel (Projects page) already lists stored bytes per project, uploads nothing
uses, and unfinished uploads, on local disk and in R2. Added:

- **Duplicate flag:** an unused upload that is an exact copy of another says "Same files as …"
  (from the SHA-256 recorded for each file at upload).
- **Archive and remove** on each unused upload:
  1. Copies every file from disk or R2 into the archive folder on the server (`ASSET_ARCHIVE_DIR`,
     default `<DATA_DIR>-archive`, kept outside the daily DATA_DIR backup).
  2. Compares each copy's size and checksum with the record.
  3. Writes `manifest.json` with the upload's record.
  4. Only then removes it from storage.
- **What it refuses:** anything a draft, published version or website uses, unfinished uploads,
  and a live project's logo or photos.
- **Restore:** copy `files/` back to `ASSET_DIR/<id>/` and `manifest.record` to
  `DATA_DIR/asset-records/<id>.json`; with R2, then run `npm run assets:push`.
- **Delete a space** (added earlier today) removes one space's draft and published versions. Its
  scan then shows as unused here.

## 4. Cleanup: what was found, what was removed

**Nothing was deleted.** The real projects, scans and test uploads are on the VPS and in R2, which I
can't reach from here. Deleting by guess would risk client data.

This PC's data folder (`server/src/data`, git-tracked seed content) holds only project and scene
JSON, no scans:

| Project | Spaces | State | Note |
|---|---|---|---|
| `basera` "Basera" | Lobby | draft | |
| `baseras` "Baseras" | Banquet Hall (published v1), Lobby | mixed | Looks like a second Basera made to avoid a name clash. |
| `basera-pool` "Basera_pool" | "basera pool", "pool", "pool" (`-pool-2`) | drafts | Three spaces with near-identical names; looks like test uploads. |
| `chyasal-house` "Chyasal House" | The Loft (published v1) | live | Sample client site. |
| `office-chyasal` "Office Chyasal" | Lobby (published v2) | live | |

Every one of these scenes points at a scan id that isn't on this PC. **Please confirm which
projects are tests before anything is removed.**

**Warning:** the live API runs from `C:\Users\Administrator\Desktop\RCAAS\server\src`. If its
`DATA_DIR` is the default `server/src/data`, these git-tracked files *are* live data, and a
`git pull` that changes them changes production.

Procedure for the VPS, once the code is deployed:

1. `cd server && npm run backup` (DATA_DIR snapshot), and keep a copy off the machine.
2. Studio → Projects → **Storage**: note each project's size and every unused or duplicate upload.
   This is the inventory.
3. For each test project you confirm: delete its spaces (project home → Delete on each card), then
   the project (⋯ → Delete). Its scans then appear as unused.
4. Storage → **Archive and remove** each unused upload you confirm. Each is copied and checked
   before removal.
5. Storage → **Remove idle uploads** for unfinished uploads older than a week.
6. Open every live client tour and website to confirm they still load.

## 5. Proposed production changes (need your approval; none applied)

1. **Deploy the current code** to the VPS. This fixes both the 163 MB upload and Mantra's publish.
   - **Before:** back up (`npm run backup`), run `git status` on the VPS (local changes to tracked
     data files would conflict), check `DATA_DIR`.
   - **Then:** `git pull`, `npm ci`, `npm run build`, and in `server/` `npm ci`.
   - **Restart:** the web and API services, in a quiet hour. Restarting the API cuts any upload in
     progress; the studio resumes it when the same files are picked again.
   - **Deploy together:** front end and API, because finalize polling and the new save route
     depend on each other.
2. **Run the API as production:** `NODE_ENV=production` in the API service's environment.
   - **Why:** today, signing in with only the team access code gives an admin session without an
     account (production turns that off). The demo booking engine is public, and the server's
     health reply exposes its folder.
   - **Before:** `SESSION_SECRET` and `EMBED_TOKEN_SECRET` must be at least 32 characters and
     `EDITOR_PASSWORD` at least 12, or the API refuses to start. Generate them with
     `openssl rand -hex 32`. Changing `SESSION_SECRET` signs everyone out once.
   - **Check first:** `node deploy/check-config.mjs`. It still assumes the WinSW paths, so read its
     output with that in mind.
3. **IIS / ARR / Cloudflare:** no change required.

## 6. Tests

| # | Test | Result |
|---|---|---|
| 1 | Upload > 150 MB | **Pass** on this PC: a 163 MB LCC-shaped package, 23 chunks, real API + fake R2, finalize 202 → ready. Not run on the VPS (needs the deploy). |
| 2 | Save after a large upload | **Pass**: a 2.29 MB save (8 views at 300 KB), which the old limit refused. |
| 3 | Publish Mantra | **Reproduced and fixed** with the same doc size; publish v1 ok. Mantra itself is only on the VPS. |
| 4 | Open an uploaded scan without re-uploading | **Pass**: publish refers to the asset; an anonymous byte-range read of a tile matched. |
| 5 | Generate H/M/L | **Not possible automatically** for LCC (see above). Uploading Medium/Low for a space: code and API path tested; the studio panel not seen in a browser. |
| 6–7 | Open each variant, switch quality | Choice logic unit-tested; loader passes the tier; the 35 viewer browser tests pass. **Not seen with real variant scans** (none on this PC). |
| 8 | Low-performance device | **Not done**: no low-end GPU or phone here. |
| 9 | Existing projects still work | All suites pass: 111 client, 224 API (2 skipped as before); types; lint (0 errors, 6 known warnings). Old docs without variants load High as before. |
| 10 | Cleanup without deleting referenced assets | Archive/remove tested on local disk and fake R2: refuses an in-use upload, archives bytes exactly, removes only the unused one. Not run on production. |

## 7. Remaining limitations

- Medium/Low need Lixel Studio exports; there is no automatic generation for LCC.
- The studio's collision occluder for boxes reads High's mesh whatever variant is loaded.
- Over 16 MB, a scene save gets ARR's plain 500 instead of the API's sentence. The smaller pictures
  make that unlikely.
- Not verified: the studio pages in a real browser, real R2 archiving, a real low-end device, and
  anything on the VPS until it is deployed.
