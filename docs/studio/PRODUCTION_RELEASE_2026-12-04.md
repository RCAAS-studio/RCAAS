# Production release, 4 December 2026: status, changes and the steps that need you

Companion to `DEPLOYMENT_READINESS_2026-12-03.md`, whose side-by-side procedure (Phases 0–6,
rollback) still applies unchanged. This file says what changed since, what is verified, and the
exact points where the VPS needs your hands and approval.

**Nothing was deployed, restarted or deleted.** This PC has no access to the VPS, and GitHub was
unreachable from it on 4 December, so the commit below is local until pushed.

## 1. Where things stand

| Area | State |
|---|---|
| 163 MB upload (background finalize) | In the code since `11d82ab`; fake-R2 163 MB test passes. **Live API still runs older code**: fixed only by deploying. |
| Mantra publish (16 MB save, 640 px view pictures) | In `86ececd`; tested. Now also refused **in the browser** with the reason when over 16 MB (ARR would otherwise show a bare 500). |
| Same project name twice, per-project storage folder | In `86ececd` / `11d82ab`; tested. Old projects keep their ids and R2 keys. |
| High / Medium / Low | Code complete (studio upload, tour picker, fallback, chosen before the first byte). **Needs Lixel Studio exports**; never seen with real variant scans or a low-end GPU. |
| Storage panel: duplicates, archive-and-remove | In `1639060`; tested on disk and fake R2. |
| **New today** | See section 2. |

## 2. Changes made today

1. **`qa-bug-hunt/` removed from git** (733 files of a disposable browser-fixture checkout were
   committed and pushed in `1639060`). The files stay on this PC; the folder is now ignored and
   excluded from type checking. They remain in history.
2. **Real visitor IPs behind Cloudflare → IIS ARR (`TRUST_PROXY`).** The API believed only a
   loopback proxy. ARR is on loopback, but it passes on Cloudflare's edge address, so every visitor
   in a region shares one rate-limit bucket (sign-in, enquiries, bookings, concierge, uploads).
   `TRUST_PROXY` now lists the proxies to believe; `server/.env.example` has the line with
   Cloudflare's ranges (check them against www.cloudflare.com/ips). In development,
   `/api/health` now shows `ip`, the address the API sees for you, so it can be checked before
   production mode hides it. *Inferred from ARR's default "preserve client IP" setting, not seen
   on the VPS*: D10b and V-IP below confirm it.
3. **Rotating secrets without breaking clients (`*_PREVIOUS`).** Production mode refuses
   `EMBED_TOKEN_SECRET` / `SESSION_SECRET` under 32 characters. Rotating `EMBED_TOKEN_SECRET` used to
   break every embed code pasted on clients' sites, and `SESSION_SECRET` every booking-engine
   conversion pixel. Put the old value in `EMBED_TOKEN_SECRET_PREVIOUS` / `SESSION_SECRET_PREVIOUS`:
   both keep working, new codes use the new secret (`server/src/pastedKeys.js`, test
   `pastedKeys.test.js`). Sessions still sign out once (12 h tokens).
4. **`npm run storage:inventory`** (`server/scripts/storage-inventory.js`): read-only. Every project
   and space (draft, published version, scans used), every stored upload with who uses it, unused
   and duplicate uploads, **scans a space points at that storage doesn't have**, unfinished
   uploads, and objects in the folder or bucket that belong to no upload (old hand-uploaded SPLAT
   files would show here). Local disk and R2. `-- --json file` writes it all.
5. **`deploy/check-config.mjs`** no longer insists on the old WinSW paths (`C:/RCAAS/data`, port
   4000). It wants `HOST=127.0.0.1`, a port, an absolute `DATA_DIR` **outside the checkout**, an
   absolute `ASSET_DIR` when local, and warns when `TRUST_PROXY` is unset.
6. **Space save over 16 MB** is refused in the studio before sending, with the API's sentence.

## 3. Verified on this PC (automated)

| Check | Result |
|---|---|
| Client tests | 112 pass |
| Server tests (disk, then fake S3) | 225 pass, 2 skipped (as before) |
| Types | pass |
| Lint | 0 errors, 6 known warnings |
| Production build | passes (placeholder gate: 29 indexable pages clean) |
| Inventory on this PC's data | runs; lists 5 projects, 8 spaces; every scan is elsewhere (VPS/R2), as expected |

**Not verified anywhere:** the VPS, real R2, a real browser session in the studio, a real 163 MB
upload through Cloudflare, real High/Medium/Low scans, an integrated-GPU laptop, a phone.

## 4. What I need from you, in order

Each step is the existing report's phase, plus today's additions. Nothing changes live until
step D.

**A. Push** (from this PC, once GitHub is reachable): `git push -u origin release/2026-12-04`, let CI go green on it, then fast-forward `main` to it (`git checkout main; git merge --ff-only release/2026-12-04; git push`). Deploy that exact commit.

**B. Discovery, read-only** — run Phase 0 of `DEPLOYMENT_READINESS_2026-12-03.md` (D2–D13) and add:

```powershell
Get-Content "$LIVE\server\.env" | Where-Object { $_ -match '^\s*TRUST_PROXY\s*=' }   # D5c [read-only]
curl.exe -s https://studio.rcaas.tech/api/health   # D14 [read-only]: old code, no "ip" yet
```

Send me the output (no secret values are printed). Tell me which projects are **tests**:
`basera-pool` ("Basera_pool", three near-identical "pool" spaces) and `baseras` ("Baseras",
published Banquet Hall) are **not** assumed disposable.

**C. Backup and build beside the live folder** — Phases 1–3 of the report (copies only; the live
service keeps running). Then, in the new release folder, the inventory against the live data,
read-only:

```powershell
cd "$REL\server"; $env:DATA_DIR = '<live DATA_DIR from D5>'; npm run storage:inventory -- --json "$BK\inventory.json"; Remove-Item Env:DATA_DIR
```

Send me `inventory.json` (it holds project names and asset ids, no secrets). That is the cleanup
inventory: nothing is removed from it without your explicit list.

**D. Switch — needs your approval and a quiet window.** Phase 4. Impact: the studio and tours are
unavailable for about a minute while both processes restart; an upload in progress stops and
resumes when the same files are picked again. Check the Storage panel's "unfinished uploads" and
ask the team first.

**E. Production mode — separate approval, after D ran cleanly for a day.** Phase 6, with these
additions to the API's `.env` (the report's command already removes and re-adds lines safely):

- `NODE_ENV=production`, `SHARED_TEAM_LOGIN=0`, `DEMO_ENGINE=0`.
- If D5 showed `SESSION_SECRET` or `EMBED_TOKEN_SECRET` under 32: generate new ones
  (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`), and put each **old**
  value in `SESSION_SECRET_PREVIOUS` / `EMBED_TOKEN_SECRET_PREVIOUS`. Existing embeds keep playing.
  `EDITOR_PASSWORD` under 12: a new one only affects new sign-ups.
- `TRUST_PROXY=` the line from `server/.env.example`, if D10b shows ARR preserving the client IP.

Then verify (V1–V3 of the report, plus):

```powershell
curl.exe -s -o NUL -w "%{http_code}`n" "https://studio.rcaas.tech/api/embed/check?space=<a live space>&key=<its key from a client's embed code>"   # V-embed: 200 and {"ok":true}
```

and before E, while still in development mode with the new code: `curl.exe -s https://studio.rcaas.tech/api/health` → `ip` should be **your** public IP (V-IP). If it is a Cloudflare address, set `TRUST_PROXY` and restart the API.

**F. Cleanup — per item, your explicit list.** From the inventory: delete test spaces/projects in
the studio, then Storage → **Archive and remove** each unused upload (copied and checksummed before
removal). Original scans that any space uses are refused by the server.

## 5. Not done, and why

- **Automatic Medium/Low generation:** the LCC SDK documents no decimation or LOD budget (rule 7).
  Lighter exports come from Lixel Studio.
- **PostgreSQL:** untouched, as instructed.
- **IIS / ARR / Cloudflare settings:** no change needed.
- **History rewrite** to drop `qa-bug-hunt` and old media from `.git`: a team decision.
