# RCAAS document migration on Windows Server

This procedure uses the RCAAS checkout, PostgreSQL 18, IIS/ARR, and the existing Task Scheduler tasks. Run the commands on the VPS only after approval at each checkpoint. Keep the existing PostgreSQL database URL, database role, and signing secrets. Set separate, approved change windows for PostgreSQL and R2.

## 1. Inspect and protect the existing deployment

Set the runbook paths in an elevated Windows PowerShell session. The preflight found file documents and local assets in the checkout, with an explicit ASSET_DIR. The API and frontend already run directly in Task Scheduler. This release keeps ASSET_DRIVER=local. The optional R2 procedure is a separate change.

~~~powershell
$repo = 'C:\Users\Administrator\Desktop\RCAAS'; $apiEnv = Join-Path $repo 'server\.env'; $legacy = Join-Path $repo 'server\src\data'; $data = 'C:\RCAAS\data'; $backupRoot = 'C:\RCAAS-backups'; $pg = 'C:\Program Files\PostgreSQL\18\bin'; $task = 'C:\RCAAS\ops\Backend-Task.ps1'; $setEnv = 'C:\RCAAS\ops\Set-BackendEnv.ps1'
Get-ScheduledTask -TaskName 'RCAAS-Backend','RCAAS-Frontend' | Select-Object TaskName,State
Get-NetTCPConnection -State Listen -LocalPort 3000,4000 | Select-Object LocalPort,OwningProcess
Select-String -LiteralPath $apiEnv -Pattern '^\s*(NODE_ENV|HOST|PORT|DATA_DIR|ASSET_DIR|ASSET_ARCHIVE_DIR|DOCUMENT_STORE|ASSET_DRIVER)\s*='
Get-Volume -DriveLetter C | Select-Object DriveLetter,SizeRemaining
& "$pg\psql.exe" -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U rcaas_app -d rcaas_db -c "select count(*) as accounts from app.users; select rolname, rolsuper, rolcreatedb, rolcreaterole from pg_roles where rolname = current_user"
~~~

Confirm four accounts and an application role with all three privilege flags false. Keep a protected account identity and role comparison in the change record. Use an authenticated smoke login after cutover to check working credentials. Record the deployed Git SHA and exact task definitions in protected storage. Inspect access permissions for the API task identity on the data, backup, and configuration folders. Restrict these paths to the principals that need them.

~~~powershell
New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null
git -C $repo rev-parse HEAD
Export-ScheduledTask -TaskName 'RCAAS-Backend' | Set-Content -LiteralPath (Join-Path $backupRoot 'backend-task-before.xml') -Encoding Unicode
Export-ScheduledTask -TaskName 'RCAAS-Frontend' | Set-Content -LiteralPath (Join-Path $backupRoot 'frontend-task-before.xml') -Encoding Unicode
Invoke-RestMethod http://127.0.0.1:4000/api/gallery/projects | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath (Join-Path $backupRoot 'gallery-before.json') -Encoding UTF8
~~~

**Approval checkpoint A**. Confirm the approved release SHA, existing task actions and working directories, API setting sources, free space, backup destination, and maintenance window. The preflight measured 29 MiB of documents, 2,421.03 MiB of assets and 3,109.67 MiB of staging across 21 directories. Allow at least 5.43 GiB for the measured data copies, plus space for any separate archive, backup, release and rollback copies. Keep the original directories. Protect the destination parents and backup directory before copying customer files, and verify permissions for the task identity. Stage the reviewed release's PowerShell helpers in C:\RCAAS\ops. Inspect configuration sources for inherited environment overrides. Before enabling production mode, validate the existing SESSION_SECRET, EMBED_TOKEN_SECRET and EDITOR_PASSWORD against the production startup checks without displaying their values. Check SHARED_TEAM_LOGIN and confirm the intended behavior using an existing account.

## 2. Move DATA_DIR before pulling code

The stop helper verifies the task state and port. Prevent scheduled triggers from restarting the backend during the copy. Resolve ASSET_DIR from the effective preflight value and the task's working directory if relative, then set `$legacyAssets` to that absolute path. Set `$assets` to the external asset directory with the commands below. If assets already reside under the old DATA_DIR, use the corresponding subdirectory in the new DATA_DIR so the full copy includes them once. Copy any separately configured archive inside the checkout to its own external directory and update its setting before pulling code. Preserve the full staging tree and every ownership record, including any orphaned records.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $task -Action Stop
if ($LASTEXITCODE -ne 0) { throw 'Backend stop failed' }
if (@(Get-NetTCPConnection -State Listen -LocalPort 4000 -ErrorAction SilentlyContinue).Count) { throw 'Port 4000 is still in use' }
$legacy = (Resolve-Path -LiteralPath $legacy).Path.TrimEnd('\'); $legacyAssets = (Resolve-Path -LiteralPath (Read-Host 'Absolute ASSET_DIR confirmed in preflight')).Path.TrimEnd('\')
$copyAssetsSeparately = $legacyAssets -ine $legacy -and !$legacyAssets.StartsWith($legacy + '\', [StringComparison]::OrdinalIgnoreCase); $assets = if ($copyAssetsSeparately) { 'C:\RCAAS\assets' } elseif ($legacyAssets -ieq $legacy) { $data } else { Join-Path $data $legacyAssets.Substring($legacy.Length + 1) }
if (Get-ChildItem -LiteralPath $legacy,$legacyAssets -Recurse -Force -Attributes ReparsePoint -ErrorAction Stop | Select-Object -First 1) { throw 'Resolve and account for linked data or asset directories before copying' }
$stagingBefore = @(Get-ChildItem -LiteralPath (Join-Path $legacy 'uploads-staging') -Directory -Force).Count; $ownersBefore = @(Get-ChildItem -LiteralPath (Join-Path $legacy 'upload-owners') -File -Force).Count
if (Test-Path -LiteralPath $data) { throw 'Choose a new empty external DATA_DIR' }; robocopy.exe $legacy $data /E /XJ /COPY:DAT /DCOPY:DAT /R:2 /W:2; if ($LASTEXITCODE -ge 8) { throw 'DATA_DIR copy failed' }
robocopy.exe $legacy $data /E /XJ /L /BYTES /R:0 /W:0; if ($LASTEXITCODE -ne 0) { throw 'DATA_DIR differs from the source' }
if ($copyAssetsSeparately) { if (Test-Path -LiteralPath $assets) { throw 'Choose a new external ASSET_DIR' }; robocopy.exe $legacyAssets $assets /E /XJ /COPY:DAT /DCOPY:DAT /R:2 /W:2; if ($LASTEXITCODE -ge 8) { throw 'ASSET_DIR copy failed' }; robocopy.exe $legacyAssets $assets /E /XJ /L /BYTES /R:0 /W:0; if ($LASTEXITCODE -ne 0) { throw 'ASSET_DIR differs from the source' } }
if (@(Get-ChildItem -LiteralPath (Join-Path $data 'uploads-staging') -Directory -Force).Count -ne $stagingBefore -or @(Get-ChildItem -LiteralPath (Join-Path $data 'upload-owners') -File -Force).Count -ne $ownersBefore) { throw 'Staging or ownership count changed' }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setEnv -EnvFile $apiEnv -DocumentStore files -DataDir $data -AssetDir $assets -AssetDriver local; if ($LASTEXITCODE -ne 0) { throw 'Backend data settings update failed' }
~~~

Review the stopped staging count against the preflight's 21 directories and account for any changes since preflight. Keep the originals and the verified cold copy. The four tracked seed files under server/src/data belong to the code release once the task uses the external DATA_DIR. If a Git update reports local tracked-file edits, compare them against the external copy and use a clean release checkout if necessary. Preserve the original checkout and its changes.

## 3. Stage the new backend in file mode

**Approval checkpoint B**. Install only the exact approved commit. Stop the backend before changing dependencies.

~~~powershell
$releaseSha = Read-Host 'Approved release commit SHA'; if ($releaseSha -notmatch '^[0-9a-f]{40}$') { throw 'Supply the full approved commit SHA' }; git -C $repo fetch origin $releaseSha; if ($LASTEXITCODE) { throw 'Fetch failed' }; git -C $repo merge --ff-only $releaseSha; if ($LASTEXITCODE -or (git -C $repo rev-parse HEAD) -ne $releaseSha) { throw 'Checkout does not match the approved release' }
$task = Join-Path $repo 'deploy\Backend-Task.ps1'; $setEnv = Join-Path $repo 'deploy\Set-BackendEnv.ps1'
Push-Location (Join-Path $repo 'server'); try { npm.cmd ci; if ($LASTEXITCODE -ne 0) { throw 'Backend install failed' } } finally { Pop-Location }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setEnv -EnvFile $apiEnv -ProductionLoopback; if ($LASTEXITCODE -ne 0) { throw 'Production settings update failed' }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $task -Action Start
if ($LASTEXITCODE -ne 0) { throw 'Backend startup failed' }
& "$pg\psql.exe" -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U rcaas_app -d rcaas_db -c "select name from app.schema_migrations order by 1; select count(*) as accounts from app.users; select count(*) as projects from app.properties"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'deploy\Backup-Database.ps1') -EnvFile $apiEnv -BackupRoot $backupRoot
~~~

Retain the existing direct Node task action if it starts this release and loads the intended server environment. If a clean checkout requires retargeting, run `powershell.exe -NoProfile -ExecutionPolicy Bypass -File $task -Action Configure -Repository $repo` while the task is stopped, before the Start command. Expect migrations 001 and 002, four existing accounts, and empty document tables on first deployment. Verify NODE_ENV is production and HOST is loopback. Configure appropriate task retry-on-failure and ignore-new-instance settings in the RCAAS task after approval. The API exits with code 1 when its document lock connection is lost. Retry requires the database to be reachable and the lock free. Capture a fresh gallery baseline after the file-mode restart. The backend accepts the older frontend's save and finalize requests during this stage.

## 4. Rehearse restoration and cut over

**Approval checkpoint C**. Restore the last snapshot into a fresh database. Restore scripts read the PostgreSQL administrator password interactively or from a protected password file. Backups contain personal data and password hashes.

~~~powershell
$snapshot = (Get-ChildItem -LiteralPath $backupRoot -Directory -Filter 'rcaas-*' | Sort-Object Name | Select-Object -Last 1).FullName
powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'deploy\Restore-Database.ps1') -Backup $snapshot -TargetDatabase rcaas_restore_test -DataTo 'C:\RCAAS-restore-test\data'
~~~

For a runtime rehearsal, use separate loopback API port, external test DATA_DIR, local or designated test storage, disposable signing secrets, and empty notification credentials. Verify account IDs, roles, password login, project ownership, published versions, and an attachment. Protect the restored copy with the same controls as the backup.

**Approval checkpoint D**. Disable or stop all RCAAS writers for the window. The dry run needs the database advisory lock and therefore runs while the API is stopped. Measure document bytes separately from scans. The importer excludes assets, attachments, and staging from its document parsing, releases old destination maps before the verification pass, and still keeps complete canonical document sets in memory. Rehearse at comparable size and measure peak Node and PostgreSQL memory on a 4 GB-equivalent system if the document JSON is large. Reserve capacity for Windows, IIS, and the frontend. The VM's exact peak depends on document structure, so do not infer it from a fixed multiplier.

~~~powershell
"{0:N0} MiB" -f ((Get-ChildItem -LiteralPath $data -Recurse -File | Where-Object { $_.Extension -in '.json','.jsonl' -and $_.FullName -notmatch '\\(assets|uploads-staging|upload-owners|attachments)\\' } | Measure-Object Length -Sum).Sum / 1MB)
Invoke-RestMethod http://127.0.0.1:4000/api/gallery/projects | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath (Join-Path $backupRoot 'gallery-before.json') -Encoding UTF8
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $task -Action Stop
powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'deploy\Backup-Database.ps1') -EnvFile $apiEnv -BackupRoot $backupRoot
Push-Location (Join-Path $repo 'server'); try { npm.cmd run db:documents -- --check-storage --report (Join-Path $backupRoot 'documents-dry-run.json'); if ($LASTEXITCODE -ne 0) { throw 'Review the document dry run' } } finally { Pop-Location }
~~~

Review conflicts, invalid files, dangling ownership and portal references, and missing stored assets. Inspect every live project's results, including Basera Boutique Hotel and Chilancho Stupa. Accept the report before applying. These commands leave account import disabled and preserve the four existing rows. Keep any documented legacy dangling references for review. Project deletion, historical versions, and retained booking data rely on soft relationships.

~~~powershell
Push-Location (Join-Path $repo 'server'); try { npm.cmd run db:documents -- --apply --check-storage --report (Join-Path $backupRoot 'documents-import.json'); if ($LASTEXITCODE -ne 0) { throw 'Document import failed' } } finally { Pop-Location }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setEnv -EnvFile $apiEnv -DocumentStore postgres
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $task -Action Start
Invoke-RestMethod http://127.0.0.1:4000/api/gallery/projects | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath (Join-Path $backupRoot 'gallery-after.json') -Encoding UTF8; Compare-Object (Get-Content (Join-Path $backupRoot 'gallery-before.json')) (Get-Content (Join-Path $backupRoot 'gallery-after.json'))
foreach ($project in (Invoke-RestMethod http://127.0.0.1:4000/api/gallery/projects)) { foreach ($space in $project.spaces) { (Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:4000/api/scenes/$($space.id)/published").StatusCode } }
~~~

A successful first PostgreSQL-mode startup marks PostgreSQL authoritative even before an accepted edit. Use the export rollback below any time that startup could have run. Keep DATABASE_URL configured throughout. The PostgreSQL lock excludes another database-backed API instance and migration commands. The write transaction uses the lock-owning session, so a lost session cannot continue writing through the read pool. The application-level lock assumes older writers have been stopped.

## 5. Frontend and optional R2 copy

**Approval checkpoint E**. The 4 GB VPS had 1.14 GB of RAM available during preflight. Build with the production public variables on an equivalent Windows/Node host and validate the artifact before transfer. Run the VPS build commands below only if the approved plan includes a separate build window with measured memory headroom. Stop the frontend task before replacing its .next output. Verify that the existing task starts Next.js on port 3000.

~~~powershell
Stop-ScheduledTask -TaskName 'RCAAS-Frontend'; for ($i = 0; $i -lt 20 -and (Get-NetTCPConnection -State Listen -LocalPort 3000 -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }; if (Get-NetTCPConnection -State Listen -LocalPort 3000 -ErrorAction SilentlyContinue) { throw 'Verify the remaining frontend process before continuing' }
Push-Location $repo; try { npm.cmd ci; if ($LASTEXITCODE -ne 0) { throw 'Frontend install failed' }; npm.cmd run build; if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed' } } finally { Pop-Location }
Start-ScheduledTask -TaskName 'RCAAS-Frontend'
~~~

**Approval checkpoint F**. R2 may be an independent migration if assets are still on disk. Inventory local and remote independently with the same document and catalogue backend. Explicit process environment values take precedence over server/.env for npm CLI tools using dotenv. A production inventory requires approval to access the bucket. Keep the bucket private. The inventory supports path verification and reports unused uploads and unexpected keys. Treat a remote conflict as a stop condition.

~~~powershell
Push-Location (Join-Path $repo 'server'); try { $env:ASSET_DRIVER = 'local'; npm.cmd run storage:inventory -- --verify-files --json (Join-Path $backupRoot 'assets-local.json'); if ($LASTEXITCODE) { throw 'Local inventory failed' }; $env:ASSET_DRIVER = 's3'; npm.cmd run storage:inventory -- --verify-files --json (Join-Path $backupRoot 'assets-r2-before.json'); if ($LASTEXITCODE) { throw 'R2 inventory failed' } } finally { Remove-Item Env:ASSET_DRIVER -ErrorAction SilentlyContinue; Pop-Location }
Push-Location (Join-Path $repo 'server'); try { npm.cmd run assets:push -- --dry-run; if ($LASTEXITCODE) { throw 'Asset migration dry run reported a conflict or error' } } finally { Pop-Location }
~~~

After reviewing the dry run, stop uploads for the final copy and repeat inventory and verification. The copier uses conditional create, verifies object length and checksum, and can safely retry. Preserve local files and all bucket objects. If production already uses R2, perform only the approved inventory and reconciliation.

~~~powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $task -Action Stop
Push-Location (Join-Path $repo 'server'); try { npm.cmd run assets:push; if ($LASTEXITCODE) { throw 'Asset copy failed' }; npm.cmd run assets:push -- --dry-run; if ($LASTEXITCODE) { throw 'Asset verification failed' } } finally { Pop-Location }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setEnv -EnvFile $apiEnv -AssetDriver s3
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $task -Action Start
~~~

## 6. Backup schedule and rollback

**Approval checkpoint G**. Schedule a daily PostgreSQL dump and filesystem snapshot. The dump and row counts use the same database snapshot. Attachments and other persistent DATA_DIR files are archived. Live filesystem contents are captured separately from the PostgreSQL snapshot. Use a stopped-state backup for a coordinated maintenance snapshot. Nightly backups omit assets and pending upload bytes together with their ownership files. Preserve them using a separate asset mirror and the cold DATA_DIR copy when required. For automated off-machine backup, use an ACL-protected encrypted share or versioned storage in a separate account, using an identity with independent network access. Test restoration against that copy before relying on it.

~~~powershell
$backupAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $repo 'deploy\Backup-Database.ps1') + '" -EnvFile "' + $apiEnv + '" -BackupRoot "' + $backupRoot + '" -RetentionDays 14 -KeepAtLeast 3')
Register-ScheduledTask -TaskName 'RCAAS database backup' -Action $backupAction -Trigger (New-ScheduledTaskTrigger -Daily -At 3:15am) -Settings (New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2)) -Principal (New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Highest)
Start-ScheduledTask -TaskName 'RCAAS database backup'
Get-Content -LiteralPath (Join-Path $backupRoot 'backup.log') -Tail 3
~~~

Use a fresh external export directory for rollback. Retain the previous asset driver and its ASSET_DIR. If ASSET_DIR defaults to the old DATA_DIR's assets folder, set its absolute path before starting file mode. Preserve any external upload archive path. Keep the database URL so all accounts remain in PostgreSQL.

~~~powershell
$rollback = 'C:\RCAAS\rollback-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '\data'
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $task -Action Stop
powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $repo 'deploy\Backup-Database.ps1') -EnvFile $apiEnv -BackupRoot $backupRoot
Push-Location (Join-Path $repo 'server'); try { npm.cmd run db:documents -- --export $rollback --carry-disk --release; if ($LASTEXITCODE) { throw 'Verified rollback export required' } } finally { Pop-Location }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $setEnv -EnvFile $apiEnv -DocumentStore files -DataDir $rollback -AssetDir $assets
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $task -Action Start
~~~

Set `$assets` to the active external ASSET_DIR before rolling back. Release happens after document readback and copying attachments, staging and upload ownership, and the old user files. The file API requires the released directory. The export becomes the common baseline for later file-mode edits and reimport. If file-mode deletions must be reflected during a subsequent reimport, review the dry run's removed rows and explicitly approve --sync-deletions. For recovery from PostgreSQL loss, restore into a new database and keep the failed database for investigation. Recovery from a backup restores the latest captured state.

## Production acceptance checklist

- [ ] Only RCAAS tasks changed. API listens on loopback 4000, frontend on 3000, and RCAAS-Backend releases its process and port on stop.
- [ ] Backend starts in production mode. Database loss closes the writer, and Task Scheduler restarts it after the database returns. The task uses a single instance.
- [ ] DATA_DIR, local assets, archive, backups, and configuration are protected outside the checkout where appropriate. Git operations cannot alter active customer files.
- [ ] Four account IDs and roles match baseline. Verify email/password login, logout, reset delivery, account menus, session persistence, and staff/project boundaries.
- [ ] Marketing, Studio, tours, and API hosts route correctly. Verify Studio's redirect, same-origin API requests, and Secure/HttpOnly host-only cookies over HTTPS.
- [ ] ARR forwards the genuine client chain. TRUST_PROXY names loopback plus the verified Cloudflare ranges where ARR preserves the Cloudflare hop. Test rate-limit isolation across client addresses and verify that access to the origin is restricted.
- [ ] Gallery groups spaces under the correct project and shows placeholders for missing assets. Open published URLs, including retained aliases, and compare expected covers.
- [ ] Publish a disposable draft and edit it again. Confirm the live version remains stable, previews use image URLs, and private or unfinished assets stay inaccessible anonymously.
- [ ] Upload a disposable splat comparable to 163 MB through the real proxy, interrupt and resume it, then verify background completion, content type, ranges, cache headers, and the bucket prefix.
- [ ] Open authored hotspots and switch between a splat and a panorama. Verify controls, retries, loading status, and quality on real target devices. Record device measurements separately.
- [ ] Verify the daily backup, capture R2 or local assets separately, restore into an isolated database, then rehearse the file rollback and review any missing or orphaned objects.
