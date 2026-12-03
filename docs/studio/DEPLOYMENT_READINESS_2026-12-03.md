# Deployment readiness audit — 3 December 2026

Read-only audit. Nothing was pulled, committed, pushed, deployed, restarted or deleted, and no
branch was changed. The live server was only read: `/api/health`, `/login`,
`/api/demo-engine/availability`, and rejected unsigned request bodies.

## 1. Git state

| Question | Answer |
|---|---|
| Branch | `main`, tracking `origin/main` |
| `86ececd` pushed? | **Yes.** `git ls-remote origin refs/heads/main` = `86ececd408b3…`. |
| Tests at `86ececd` (exported with `git archive`, run in a scratch folder) | Client 111/111 pass. **Server: 1 failure** (`finalize-jobs.test.js` "New project: the first scan is checked…"), 223 pass, 2 skipped. A test-only mistake (the test stopped creating the project it later uses); product code is fine. The uncommitted one-line fix repairs it. |
| CI on `86ececd` | Not checked (no `gh` on this PC). CI runs `npm test` before build and the Pages publish, so the run should be **red**, and GitHub Pages wasn't updated. CI never deploys to the VPS. |
| VPS code | **Older than `11d82ab` (1 Dec).** Its API has no `GET /api/assets/:id/finalize`, which that commit added. The exact commit is unknown until you run D2 below. |
| VPS mode | API: **development mode** (health shows pid/folder; demo engine answers). Web: **production build** (`x-nextjs-cache: HIT`, prerendered). |

### Uncommitted changes (working tree)

| File | Group |
|---|---|
| `server/src/routes/storage.js` | Storage tools: duplicate flag, archive-and-remove |
| `src/features/studio/StorageDialog.tsx` | Storage tools: button, duplicate note |
| `src/lib/api.ts` | Storage tools: `archiveUnusedUpload`, `sameAs` type |
| `server/test/assets-privacy.test.js` | Storage tools: tests (local + fake S3) |
| `server/test/finalize-jobs.test.js` | Naming: the one-line test fix (makes server tests pass) |
| `src/features/studio/NewProjectDialog.tsx` | Naming: comment only |
| `.gitignore` (`server/src/data-archive/`), `server/.env.example` (`ASSET_ARCHIVE_DIR`) | Storage tools |
| `CLAUDE.md`, `docs/studio/UPLOAD_PUBLISH_STORAGE_2026-12-03.md`, this file | Documentation |
| `qa-bug-hunt/` (untracked) | Local test scratch. **Never deploy.** |

## 2. What `86ececd` contains, by group

| Group | Files in `86ececd` |
|---|---|
| **A. Upload and publishing fixes** | `server/src/index.js` (2 MB limit skips the space save), `server/src/routes/scenes.js` (`sceneBody`, 16 MB after sign-in), `src/features/scene/App.tsx` (view pictures ≤ 640 px), `server/src/store.js` (warning wording), `publishing/PublishButton.tsx` + `editor.css` (Required / Recommended), `server/test/api.test.js` |
| **A2. Delete a space** (today's first request) | `routes/scenes.js` (DELETE), `store.js deleteScene`, `app/studio/[property]/page.tsx`, `home.css`, `lib/api.ts deleteScene`, `api.test.js` |
| **B. Project naming** | `store.js createProperty` (same name → `-2`), `api.test.js`, `finalize-jobs.test.js` (the broken version) |
| **C. Quality variants** | `store.js lighterVariants` + listing, `@types/scene.types.ts`, `scene/scenes.ts`, `scene/variants.ts` (new), `tour/TourClient.tsx`, `scene/useSceneManager.ts`, `scene/deviceTier.ts` (manual pick), `scene/sceneDoc.ts`, `studio/Uploader.tsx`, `editor/QualitySection.tsx` (new), `editor/SceneInspector.tsx`, `tour/Viewer.tsx` + `viewer.css`, `lib/i18n.ts`, `test/client.test.mjs` |
| **D. Viewer stability, phase 2 (1 Dec, also in this commit)** | `App.tsx` (pixel-ratio drop in place, WebGL context-lost notice), `deviceTier.ts` (quality watch, `canvasDpr`), `lccConfig.ts`, `renderLoop.tsx` (idle 30 fps), `useSceneManager.ts`, `test/browser/*`, `test/viewer-quality.test.mjs` |
| **E. Documentation** | `CLAUDE.md` |
| Storage cleanup tools | **Not in `86ececd`**: all uncommitted. |

**Also ships, because the VPS is older:** every commit since the VPS's own. At least these two:

- **`11d82ab` (1 Dec):**
  - Background finalize, which is the 163 MB fix.
  - Per-project R2 folders: new uploads go to `<project>/assets/<id>/`.
  - With `NEXT_PUBLIC_STUDIO_URL` set, `/login` and `/studio` on other hosts redirect to the studio
    host.
  - `assets:push` and `check-config` changes.
- **`b5ce8f7` (1 Dec):** viewer movement and camera fixes (guided tour, joystick, Orbit, dropdowns).

If the VPS is older than 17 November, more ships: the marketing and SEO passes and phases 4–5.
D2 below tells us exactly.

## 3. Dependencies between the changes

- **A, the 16 MB save:** server only, works alone. The 640 px pictures are client only. Both are
  independent of everything else.
- **A, the 163 MB fix (`11d82ab`):** the **front end and API must deploy together**. The new
  studio polls `GET …/finalize` (absent on the old API), and the new API answers finalize with 202
  (the old studio expects 200 with the result).
- **A2:** the delete button needs the server route (alone, the button would 404). The server route
  alone is harmless.
- **B:** server only. It relies on the New project dialog remembering a created project (already in
  the code), so a retry doesn't make a twin. A lost network reply could still make a second
  "Mantra" (`mantra-2`).
- **C:**
  - Client without server: no variants are listed, so everyone loads High, as today.
  - Server without client: the extra field is ignored.
  - The tour's Quality picker builds on D's `deviceTier.ts`, so C and D ship together, and both
    live in `86ececd`.
- **Storage tools:** client and server together. They use the asset records that `11d82ab`-era
  finalize writes. The archive folder defaults to `<DATA_DIR>-archive`. With the default
  `DATA_DIR` that is inside the checkout, which is why the `.gitignore` line matters.
- **Tests:** the server suite passes only with the uncommitted `finalize-jobs.test.js` line.
  Deploying `86ececd` as-is fails `npm test` on the VPS (the checklist stops there) and CI stays red.

**Recommendation:** after your approval, commit the uncommitted work as one commit on top of
`86ececd`, push, let CI go green, and deploy that commit.

## 4. Git-tracked data and what a pull would do

Git tracks 17 runtime files under `server/src/data/`. Everything else there is git-ignored:
`assets/`, `asset-records/`, `uploads-staging/`, `upload-owners/`, `users/`, `sites/`,
`reservations/`, `leads/`, `activity/`, `stats/`, `backups/`.

| Tracked file | Assets it references |
|---|---|
| `properties/basera.json`, `basera-pool.json`, `office-chyasal.json` | — |
| `properties/baseras.json` | `brand_baseras` |
| `properties/chyasal-house.json` | `brand_chyasal-house` |
| `scenes/basera-lobby.json` | `ast_3d50c11e7758` |
| `scenes/basera-pool-basera-pool.json` | `ast_8036d6d80415` |
| `scenes/basera-pool-pool.json` | `ast_8830998fab36` |
| `scenes/basera-pool-pool-2.json` | `ast_b4286a7adaa6` |
| `scenes/baseras-banquet-hall.json`, `@1` | `ast_adbe8d032068` |
| `scenes/baseras-lobby.json` | `ast_3f0e06abad88` |
| `scenes/chyasal-house-loft.json`, `@1`; `scenes/office-chyasal-lobby.json`, `@1`, `@2` | `ast_32407926daa3` |

The live API runs from `C:\Users\Administrator\Desktop\RCAAS\server\src`. **If its `DATA_DIR` is
unset**, the default is `server\src\data` inside that checkout, so the 17 files above *are* live
production files, and a `git pull` in that folder would act on them:

| Situation for a tracked data file | What `git pull` does |
|---|---|
| Changed upstream, untouched on the VPS since checkout | **Overwritten** with the repository copy, which may be an older copy from another PC. Live edits since are lost. |
| Changed upstream and changed by the app on the VPS | Pull **aborts** ("would be overwritten"). No damage, but the usual "fix" (`git stash`, `git reset --hard`, `git checkout .`) **destroys live data**. |
| **Deleted upstream** (commit `4f71e84`, 13 Nov, deleted 5 projects and ~40 scene files, among them `basera-boutique-hotel-mantra.json`) | If the VPS is older than `4f71e84` and the file is unmodified there: **deleted from the live disk**. |
| Added upstream at a path the VPS already has as an untracked file (`basera-pool*`, `baseras*` added 19 and 27 Nov) | Pull **aborts** ("untracked working tree files would be overwritten"). Same danger if "fixed" with `git clean`. |
| Live files git doesn't track (new projects such as Mantra, `users/`, `sites/`, `assets/`, records…) | Untouched by pull. **Destroyed by `git clean -fdx`.** |

If `ASSET_DRIVER=local` and `ASSET_DIR` is relative (`./src/data/assets` in the example), scans also
live inside the checkout.

The exact list of affected files needs the VPS commit (D2):
`git diff --name-status <VPS_HEAD> <TARGET> -- server/src/data`.
Send me D2's hash and I'll produce it from this PC.

**R2:** no deploy step reads, writes or deletes bucket objects. After the deploy, new uploads go to
`<project prefix>/assets/<id>/` (from `11d82ab`); existing objects keep their keys and stay
readable.

## 5. Proposed deployment method: side by side, never `git pull` in the live folder

1. **Discover (read-only):** live commit, data folder, env keys, how Node is started, IIS/ARR
   rules.
2. **Back up**, without stopping anything: copy the live data folder, both env files and the git
   state to a dated folder, with SHA-256 hashes.
3. **Build a new release in a new folder** (`C:\RCAAS-releases\<stamp>`) from an exact commit, with
   `git clone` + detached checkout. The live checkout, its branch and its data are not touched.
   Run tests there before any `.env` exists in it, so no test can reach real email or SMS.
4. **Point the new release at the live data by absolute path:** `DATA_DIR` (and `ASSET_DIR` if
   local) in its `server\.env`. Its own git-tracked seed files are never read.
5. **Pre-flight the new API** on port 4100 against the *backup copy*, with email/SMS/WhatsApp URLs
   pointed at a dead local port so queued messages can't be resent. Compare health and project
   lists with live, then stop it.
6. **Switch in a quiet window:**
   1. Stop the live API and web Node processes.
   2. Make a final backup.
   3. Point the start-up mechanism at the new folder. Either swap the path the tasks use (rename
      the live folder aside and put a junction at the old path), or edit the tasks' working
      folder. Which one depends on discovery D9 and D10. If IIS's site folder is inside the
      checkout, the junction swap is **not** safe.
   4. Start both on the same ports, so IIS/ARR need no change.
7. **Phase 1 runs in today's mode** (development) for at least a day. **Phase 2** switches the API to
   production mode in a separate, smaller change. One change at a time, each reversible.

**Rollback:** stop the new processes, point start-up back at the old folder (left untouched, with
its own `.env`), and start. No data migration is involved, but things written by the new code stay
behind:

- `storagePrefix` on projects that got an upload.
- `job` fields in asset records.
- Spaces deleted with the new button.
- With R2, **uploads made after the deploy**: they live under `<prefix>/assets/<id>/`, which the
  old code can't read. Those spaces would show no 3D until you redeploy.

**Data restore**, only if the data itself is damaged: restore the backup into a **new** folder and
point `DATA_DIR` at it. Never copy over the live folder and never use `robocopy /MIR` onto it.

## 6. Production mode: settings, secrets and their side effects

The API reads `server\.env` through dotenv. A machine- or user-level environment variable with the
same name **wins over** `.env` (dotenv doesn't override). Check D5b.

| Setting | Production requirement | Side effect of changing it |
|---|---|---|
| `NODE_ENV` | `production` | Turns off the shared team sign-in, the demo engine, the health details and localhost origins. Cookies get the `Secure` flag (fine behind Cloudflare HTTPS). |
| `SESSION_SECRET` | ≥ 32 characters, not `change-me…`. **API refuses to start otherwise.** | If changed: everyone is signed out once, and every hotel's **booking-engine conversion pixel** key changes, so each "Booked on your own booking page" snippet must be pasted again. |
| `EMBED_TOKEN_SECRET` | ≥ 32, not `change-me…`. **Refuses to start otherwise.** | If changed: **every embed code on clients' own websites stops working** (the key in the iframe URL is an HMAC of this secret) until new codes are sent. If today's is shorter than 32, that's a decision for you: rotate and re-send embed codes, or ask me for a small change that keeps accepting the old key for existing embeds. |
| `EDITOR_PASSWORD` | ≥ 12 (`check-config` wants ≥ 32 and all three different). **Refuses to start under 12.** | It is the team access code for sign-up, and for the shared sign-in that production turns off. Changing it only affects new sign-ups. |
| `SHARED_TEAM_LOGIN` | `0` or absent. Never `1`. | Sessions made with the team code alone stop working at once. **Make sure an admin can sign in with email + password first.** |
| `DEMO_ENGINE` | `0` or absent | Any room hotspot whose availability link points at `/api/demo-engine` shows "don't know" (D12 finds them). |
| `CLIENT_ORIGIN`, `STUDIO_URL` (+ `TOURS_URL`, `SITES_DOMAIN` if used) | Unchanged from today. They must equal the web's `NEXT_PUBLIC_*` values. | — |
| `DATA_DIR` | Absolute path to the live data (side-by-side deploy) | Wrong path: the API reads seed data and the studio *looks* empty (nothing lost; fix the path). |
| `ASSET_DRIVER`, `ASSET_DIR` / `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_PREFIX`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Unchanged. `ASSET_DIR` absolute if local. | — |
| `HOST`, `PORT` | Whatever ARR targets today | — |
| Optional, unchanged | `RESEND_API_KEY`, `LEADS_FROM`, `LEADS_TO`, `DATABASE_URL` (+ `DATABASE_CA_FILE`), `ANTHROPIC_API_KEY`, `AI_MONTHLY_TOKENS`, `SMS_*`, `WHATSAPP_*`, `ASSET_ARCHIVE_DIR` (new, optional) | — |

### How to verify after the switch (no secret needed)

| Check | Before (today) | After |
|---|---|---|
| `curl.exe -s https://studio.rcaas.tech/api/health` | `{"ok":true,"failing":[],"service":…,"pid":…,"dir":…}` | exactly `{"ok":true}` |
| `curl.exe -s -o NUL -w "%{http_code}" https://studio.rcaas.tech/api/demo-engine/availability` | `200` | `404` |
| Password-only login with a dummy value (command V3) | `401` "Wrong password." | `403` "…shared team sign-in is switched off on this server." |
| Email + password sign-in in the browser | works | works; the cookie shows **Secure** in DevTools → Application → Cookies |
| A non-admin account opening another client's project | 404 | 404 |

## 7. Checklist (Administrator PowerShell on the VPS, one command per line)

Lines marked **[read-only]** change nothing. Nothing below should run until you approve that
phase. `<…>` are values to fill in from discovery. Run each phase in one PowerShell window, so the
variables from its first lines carry through.

### Phase 0 — discovery [read-only]; send me the output of D2, D3, D4, D5, D5b, D7–D10 (no secret values are printed)

```powershell
$LIVE = 'C:\Users\Administrator\Desktop\RCAAS'; $STAMP = Get-Date -Format 'yyyyMMdd-HHmm'
git -C $LIVE rev-parse HEAD; git -C $LIVE log -1 --format='%h %ci %s'; git -C $LIVE branch --show-current   # D2 [read-only]
git -C $LIVE status --porcelain --untracked-files=all -- server/src/data   # D3 [read-only]
Get-Content "$LIVE\server\.env" | Where-Object { $_ -match '^\s*[A-Za-z_][A-Za-z0-9_]*\s*=' } | ForEach-Object { ($_ -split '=',2)[0].Trim() }   # D4 key names only [read-only]
Get-Content "$LIVE\server\.env" | Where-Object { $_ -match '^\s*(SESSION_SECRET|EMBED_TOKEN_SECRET|EDITOR_PASSWORD|NODE_ENV|SHARED_TEAM_LOGIN|DEMO_ENGINE|DATA_DIR|ASSET_DRIVER|ASSET_DIR|HOST|PORT)\s*=' } | ForEach-Object { $k,$v = $_ -split '=',2; $k=$k.Trim(); $v=$v.Trim().Trim('"'); if ($k -match 'SECRET|PASSWORD') { "$k length=$($v.Length) placeholder=$($v -like 'change-me*')" } else { "$k=$v" } }   # D5 lengths, not values [read-only]
foreach ($n in 'NODE_ENV','DATA_DIR','PORT','SESSION_SECRET','EMBED_TOKEN_SECRET','EDITOR_PASSWORD','SHARED_TEAM_LOGIN') { foreach ($s in 'Machine','User') { if ([Environment]::GetEnvironmentVariable($n,$s)) { "$n is set at $s level" } } }   # D5b overrides, names only [read-only]
Get-ChildItem -Force -LiteralPath $LIVE -Filter '.env*' | Select-Object Name,Length,LastWriteTime   # D6 web env files [read-only]
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Select-Object ProcessId,ParentProcessId,CommandLine | Format-List   # D7 [read-only]
Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -in 3000,3001,4000 } | Select-Object LocalAddress,LocalPort,OwningProcess   # D8 [read-only]
Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\Microsoft\*' } | ForEach-Object { [pscustomobject]@{ Name=$_.TaskName; State=$_.State; Exec=($_.Actions.Execute -join ';'); Args=($_.Actions.Arguments -join ';'); Dir=($_.Actions.WorkingDirectory -join ';') } } | Format-List   # D9 [read-only]
& "$env:windir\System32\inetsrv\appcmd.exe" list site; & "$env:windir\System32\inetsrv\appcmd.exe" list vdir   # D10 sites and physical paths [read-only]
& "$env:windir\System32\inetsrv\appcmd.exe" list config -section:system.webServer/proxy   # D10b ARR settings [read-only]
$DATA = "$LIVE\server\src\data"   # D11: use the DATA_DIR from D5 instead if it is set
Get-ChildItem -LiteralPath $DATA | Select-Object Name; Get-ChildItem -LiteralPath $DATA -Recurse -File | Measure-Object Length -Sum | Select-Object Count,Sum   # D11 [read-only]
Get-ChildItem -LiteralPath $DATA -Recurse -Filter *.json | Select-String -Pattern 'demo-engine' -List | Select-Object Path   # D12 [read-only]
Get-PSDrive -PSProvider FileSystem | Select-Object Name,Used,Free; node -v; npm -v   # D13 [read-only]
```

### Phase 1 — backup (no stop; copies only)

```powershell
$BK = "C:\RCAAS-backups\$STAMP"; New-Item -ItemType Directory -Force -Path $BK | Out-Null
icacls $BK /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F"   # admins and SYSTEM only: it will hold .env copies
robocopy "$DATA" "$BK\data" /E /COPY:DAT /DCOPY:T /R:2 /W:2 /NP /LOG:"$BK\data-copy.log"; if ($LASTEXITCODE -ge 8) { throw "data copy failed ($LASTEXITCODE)" }
Copy-Item -LiteralPath "$LIVE\server\.env" -Destination "$BK\api.env"; Get-ChildItem -Force -LiteralPath $LIVE -Filter '.env*' | Copy-Item -Destination $BK
git -C $LIVE rev-parse HEAD | Out-File "$BK\live-commit.txt"; git -C $LIVE status --porcelain --untracked-files=all | Out-File "$BK\live-status.txt"
Get-ChildItem -LiteralPath "$BK\data" -Recurse -File | Get-FileHash -Algorithm SHA256 | Select-Object Hash,Path | Export-Csv "$BK\data-sha256.csv" -NoTypeInformation
"live files: $((Get-ChildItem -LiteralPath $DATA -Recurse -File).Count)  backup files: $((Get-ChildItem -LiteralPath "$BK\data" -Recurse -File).Count)"
# only if ASSET_DRIVER=local (D5):  robocopy "<ASSET_DIR>" "$BK\assets" /E /COPY:DAT /DCOPY:T /R:2 /W:2 /NP /LOG:"$BK\assets-copy.log"
# then copy $BK off the VPS (another machine or your PC) before Phase 4
```

### Phase 2 — build the new release beside the live one (live untouched)

```powershell
$TARGET = '<approved commit hash>'; $REL = "C:\RCAAS-releases\$STAMP"
git clone --no-checkout https://github.com/RCAAS-studio/RCAAS.git $REL; git -C $REL checkout --detach $TARGET
Set-Location $REL; npm ci; if ($LASTEXITCODE) { throw 'npm ci failed' }; npm --prefix server ci; if ($LASTEXITCODE) { throw 'server npm ci failed' }
npm test; if ($LASTEXITCODE) { throw 'tests failed: stop here' }   # before any .env exists in the release
Copy-Item -LiteralPath "$LIVE\server\.env" -Destination "$REL\server\.env"; Get-ChildItem -Force -LiteralPath $LIVE -Filter '.env*' | Copy-Item -Destination $REL
$e = "$REL\server\.env"; $keep = @(Get-Content $e | Where-Object { $_ -notmatch '^\s*DATA_DIR\s*=' }); [IO.File]::WriteAllLines($e, $keep + "DATA_DIR=$($DATA -replace '\\','/')")   # absolute live data path, written without a BOM
# only if ASSET_DRIVER=local and ASSET_DIR is relative:  $keep = @(Get-Content $e | Where-Object { $_ -notmatch '^\s*ASSET_DIR\s*=' }); [IO.File]::WriteAllLines($e, $keep + 'ASSET_DIR=<absolute live asset path, forward slashes>')
npm run build; if ($LASTEXITCODE) { throw 'build failed' }
```

### Phase 3 — pre-flight the new API against the backup copy (live untouched)

```powershell
$env:PORT='4100'; $env:DATA_DIR="$BK\data"; $env:RESEND_API_URL='http://127.0.0.1:9/'; $env:SMS_API_URL='http://127.0.0.1:9/'; $env:WHATSAPP_API_URL='http://127.0.0.1:9/'; $env:SCHEDULE_TICK_MS='86400000'
$pre = Start-Process -FilePath node -ArgumentList 'src/index.js' -WorkingDirectory "$REL\server" -PassThru -WindowStyle Hidden; Start-Sleep -Seconds 5
Invoke-RestMethod http://127.0.0.1:4100/api/health; (Invoke-RestMethod http://127.0.0.1:4100/api/gallery).Count; (Invoke-RestMethod https://studio.rcaas.tech/api/gallery).Count   # both counts should match
Stop-Process -Id $pre.Id; Remove-Item Env:PORT,Env:DATA_DIR,Env:RESEND_API_URL,Env:SMS_API_URL,Env:WHATSAPP_API_URL,Env:SCHEDULE_TICK_MS
```

### Phase 4 — switch (quiet window; exact commands confirmed after D7–D10)

```powershell
# Studio → Projects → Storage → "Unfinished uploads": make sure nobody is uploading.
Get-ScheduledTask -TaskName '<API task>','<web task>' | Stop-ScheduledTask   # names from D9
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*$LIVE*" -or $_.ProcessId -in (Get-NetTCPConnection -State Listen -LocalPort 3000,4000 -ErrorAction SilentlyContinue).OwningProcess } | ForEach-Object { Stop-Process -Id $_.ProcessId }
robocopy "$DATA" "$BK\data-final" /E /COPY:DAT /DCOPY:T /R:2 /W:2 /NP /LOG:"$BK\data-final.log"; if ($LASTEXITCODE -ge 8) { throw 'final copy failed: start the OLD processes again' }
# Variant A, only if D9/D10 show IIS and the tasks use just the folder path (3 lines, in order):
Rename-Item -LiteralPath $LIVE -NewName "RCAAS-pre-$STAMP"; $OLD = "C:\Users\Administrator\Desktop\RCAAS-pre-$STAMP"; Test-Path "$OLD\server\src\data"   # must print True
$e = "$REL\server\.env"; $keep = @(Get-Content $e | Where-Object { $_ -notmatch '^\s*DATA_DIR\s*=' }); [IO.File]::WriteAllLines($e, $keep + "DATA_DIR=$(("$OLD\server\src\data") -replace '\\','/')")   # REQUIRED: $LIVE is about to become the new release, so the old path would read its seed data
New-Item -ItemType Junction -Path $LIVE -Target $REL
# Variant B: point each task's working folder at $REL (and $REL\server for the API) in Task Scheduler.
Get-ScheduledTask -TaskName '<API task>','<web task>' | Start-ScheduledTask
```

### Phase 5 — verify Phase 1 (still development mode)

```powershell
curl.exe -s https://studio.rcaas.tech/api/health   # V1: ok:true, and "dir" now names the new release
curl.exe -s -o NUL -w "%{http_code}`n" https://studio.rcaas.tech/api/assets/ast_probe/finalize   # V2: 401 (the new route exists); 404 meant old code
# In the browser: sign in, every project and space present, a live tour opens, Mantra publishes, a >150 MB upload finishes, one existing client embed still plays.
```

### Rollback (Phase 4 undone)

```powershell
Get-ScheduledTask -TaskName '<API task>','<web task>' | Stop-ScheduledTask; Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*RCAAS*" } | ForEach-Object { Stop-Process -Id $_.ProcessId }
cmd /c rmdir "$LIVE"; Rename-Item -LiteralPath "C:\Users\Administrator\Desktop\RCAAS-pre-$STAMP" -NewName 'RCAAS'   # Variant A only. rmdir removes the junction, never its target. Do NOT use Remove-Item -Recurse on a junction.
Get-ScheduledTask -TaskName '<API task>','<web task>' | Start-ScheduledTask
```

### Phase 6 — production mode (separate window, after Phase 1 has run cleanly)

```powershell
curl.exe -s -X POST -H "Content-Type: application/json" -d "{\"password\":\"not-the-code\"}" https://studio.rcaas.tech/api/auth/login   # V3 before: 401 Wrong password
# Confirm an admin signs in with EMAIL + password in the browser. Decide on any secret under its minimum (section 6) BEFORE continuing.
$e = "$REL\server\.env"; $keep = @(Get-Content $e | Where-Object { $_ -notmatch '^\s*(NODE_ENV|SHARED_TEAM_LOGIN|DEMO_ENGINE)\s*=' }); [IO.File]::WriteAllLines($e, $keep + 'NODE_ENV=production' + 'SHARED_TEAM_LOGIN=0' + 'DEMO_ENGINE=0')
$env:PORT='4100'; $env:DATA_DIR="$BK\data-final"; $env:RESEND_API_URL='http://127.0.0.1:9/'; $env:SMS_API_URL='http://127.0.0.1:9/'; $env:WHATSAPP_API_URL='http://127.0.0.1:9/'; $env:SCHEDULE_TICK_MS='86400000'; $pre = Start-Process -FilePath node -ArgumentList 'src/index.js' -WorkingDirectory "$REL\server" -PassThru -WindowStyle Hidden; Start-Sleep -Seconds 5; $pre.HasExited   # False = secrets pass; True = it refused to start
Invoke-RestMethod http://127.0.0.1:4100/api/health; Stop-Process -Id $pre.Id -ErrorAction SilentlyContinue; Remove-Item Env:PORT,Env:DATA_DIR,Env:RESEND_API_URL,Env:SMS_API_URL,Env:WHATSAPP_API_URL,Env:SCHEDULE_TICK_MS
Get-ScheduledTask -TaskName '<API task>' | Stop-ScheduledTask; Get-NetTCPConnection -State Listen -LocalPort 4000 | ForEach-Object { Stop-Process -Id $_.OwningProcess }; Get-ScheduledTask -TaskName '<API task>' | Start-ScheduledTask   # API only; the web is untouched
curl.exe -s https://studio.rcaas.tech/api/health   # expect exactly {"ok":true}
curl.exe -s -o NUL -w "%{http_code}`n" https://studio.rcaas.tech/api/demo-engine/availability   # expect 404
curl.exe -s -X POST -H "Content-Type: application/json" -d "{\"password\":\"not-the-code\"}" https://studio.rcaas.tech/api/auth/login   # expect 403 "switched off"
# Undo Phase 6: remove the three lines just added (or set NODE_ENV=development), restart the API task the same way.
```

## 8. Open items before any approval

1. **Your choice of target:** commit the uncommitted work and deploy that (recommended), or deploy
   `86ececd` and skip the Storage tools (its `npm test` step fails on one test).
2. **D2–D10 output**, so I can give you the exact pull-impact list and finalize Phase 4's commands
   (task names, IIS paths, junction or task edit).
3. **Secrets under their minimum length** (from D5): especially `EMBED_TOKEN_SECRET`, because
   rotating it breaks clients' embed codes.
4. **An admin account with email sign-in** confirmed before Phase 6.
