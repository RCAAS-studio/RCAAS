# Restore a Backup-Database.ps1 folder into a NEW database, to test a backup or to recover
# (deploy/DOCUMENTS.md). It never restores over an existing database: -TargetDatabase must not
# exist. Connects as -AdminUser (a role that may create databases, e.g. postgres); psql and
# pg_restore ask for its password themselves (or use a protected PGPASSFILE). Windows PowerShell 5.1+.
#
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File <repo>\deploy\Restore-Database.ps1 -Backup C:\RCAAS-backups\rcaas-20261217T031500Z -TargetDatabase rcaas_restore_test
#
# Checks every file against manifest.json, creates the database owned by -Owner, restores the dump
# (no ownership or privilege statements from the source), compares row counts with the manifest,
# and with -DataTo extracts data.tar.gz into a new empty folder.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Backup,
    [Parameter(Mandatory = $true)][ValidatePattern('^[a-z_][a-z0-9_]{0,62}$')][string]$TargetDatabase,
    [string]$PgBin = 'C:\Program Files\PostgreSQL\18\bin',
    [string]$PgHost = '127.0.0.1',
    [int]$Port = 5432,
    [string]$AdminUser = 'postgres',
    [ValidatePattern('^[a-z_][a-z0-9_]{0,62}$')][string]$Owner = 'rcaas_app',
    [string]$DataTo
)
$ErrorActionPreference = 'Stop'
$dir = (Resolve-Path -LiteralPath $Backup).Path
$manifest = Get-Content -LiteralPath (Join-Path $dir 'manifest.json') -Raw | ConvertFrom-Json
if (@($manifest.files.PSObject.Properties).Count -ne 2 -or !$manifest.files.'rcaas_db.dump' -or !$manifest.files.'data.tar.gz') { throw 'Backup manifest lacks the expected dump and data archive.' }
if (!$manifest.rowCounts.users -and $manifest.rowCounts.users -ne 0) { throw 'Backup manifest lacks the account row count.' }
if ($DataTo -and (Test-Path -LiteralPath $DataTo) -and (Get-ChildItem -LiteralPath $DataTo -Force | Select-Object -First 1)) { throw "$DataTo is not empty." }
foreach ($p in $manifest.files.PSObject.Properties) {
    if ((Get-FileHash -LiteralPath (Join-Path $dir $p.Name) -Algorithm SHA256).Hash.ToLower() -ne $p.Value.sha256) { throw "Checksum mismatch: $($p.Name). Do not restore this backup." }
}
Write-Output "Manifest checked: $($manifest.files.PSObject.Properties.Name -join ', ') from $($manifest.createdAt)."
$psql = Join-Path $PgBin 'psql.exe'
$conn = @('--no-psqlrc', '-h', $PgHost, '-p', $Port, '-U', $AdminUser)
$exists = & $psql @conn -d postgres -At -c "select 1 from pg_database where datname = '$TargetDatabase'"
if ($LASTEXITCODE -ne 0) { throw 'Could not reach PostgreSQL as the admin user.' }
if ($exists -eq '1') { throw "Database $TargetDatabase exists. Restore only into a new database." }
& $psql @conn -d postgres -v ON_ERROR_STOP=1 -c "create database $TargetDatabase owner $Owner encoding 'UTF8' template template0"
if ($LASTEXITCODE -ne 0) { throw 'Could not create the database.' }
# as the owner's objects: the restored schema belongs to -Owner, as the live one does
& (Join-Path $PgBin 'pg_restore.exe') -h $PgHost -p $Port -U $AdminUser --role=$Owner --exit-on-error --no-owner --no-privileges --dbname=$TargetDatabase (Join-Path $dir 'rcaas_db.dump')
if ($LASTEXITCODE -ne 0) { throw "pg_restore failed; $TargetDatabase is incomplete: drop it before trying again." }
$diff = 0
foreach ($t in $manifest.rowCounts.PSObject.Properties) {
    if ($t.Name -notmatch '^[a-z_][a-z0-9_]*$') { throw 'Backup manifest contains an invalid table name.' }
    $count = & $psql @conn -d $TargetDatabase -At -v ON_ERROR_STOP=1 -c "select count(*) from app.$($t.Name)"
    if ($LASTEXITCODE -ne 0 -or $count -notmatch '^\d+$') { throw "Could not verify app.$($t.Name)." }
    $n = [int64]$count
    $note = if ($n -eq [int64]$t.Value) { 'same' } else { $diff++; "manifest said $($t.Value)" }
    Write-Output ('  app.{0,-24} {1,8}  {2}' -f $t.Name, $n, $note)
}
if ($diff) { throw "$diff table count(s) differ from the manifest. Investigate before using $TargetDatabase." }
if ($DataTo) {
    New-Item -ItemType Directory -Path $DataTo -Force | Out-Null
    & (Join-Path $env:SystemRoot 'System32\tar.exe') -xzf (Join-Path $dir 'data.tar.gz') -C $DataTo
    if ($LASTEXITCODE -ne 0) { throw 'Could not extract data.tar.gz.' }
    Write-Output "DATA_DIR copy extracted to $DataTo."
}
Write-Output "Restored into $TargetDatabase."
