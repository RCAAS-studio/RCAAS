# Daily backup of the RCAAS database (pg_dump) and data folder, with the API running
# (deploy/DOCUMENTS.md). Windows PowerShell 5.1+. Reads DATABASE_URL and DATA_DIR from the API's
# env file through with-env.mjs: no password on a command line, in this script or in its output.
#
#   powershell.exe -NoProfile -ExecutionPolicy Bypass -File <repo>\deploy\Backup-Database.ps1 -EnvFile <repo>\server\.env
#
# Each backup is a folder rcaas-<UTC time> under -BackupRoot (outside the code and DATA_DIR):
# rcaas_db.dump, data.tar.gz, manifest.json. Backups older than -RetentionDays are deleted after
# a new one succeeds, always keeping the newest -KeepAtLeast. -OffsitePath (a UNC share on another
# machine) gets a copy, checked file by file. A failed run leaves .partial-* to inspect.
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$EnvFile,
    [string]$PgBin = 'C:\Program Files\PostgreSQL\18\bin',
    [string]$BackupRoot = 'C:\RCAAS-backups',
    [string]$DataDir,
    [ValidateRange(1, 3650)][int]$RetentionDays = 14,
    [ValidateRange(1, 1000)][int]$KeepAtLeast = 3,
    [string]$OffsitePath
)
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$envPath = (Resolve-Path -LiteralPath $EnvFile).Path
$node = (Get-Command node.exe -ErrorAction Stop).Source
if (-not (Test-Path -LiteralPath (Join-Path $PgBin 'pg_dump.exe'))) { throw "No pg_dump.exe in $PgBin (set -PgBin to PostgreSQL's bin folder)." }
if ($OffsitePath -and -not (Test-Path -LiteralPath $OffsitePath -PathType Container)) { throw 'The off-machine folder is not reachable by this account.' }
New-Item -ItemType Directory -Path $BackupRoot -Force | Out-Null
$root = (Resolve-Path -LiteralPath $BackupRoot).Path.TrimEnd('\')
$log = Join-Path $root 'backup.log'
$lock = [IO.File]::Open((Join-Path $root '.backup.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
try {
    $id = 'rcaas-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
    $partial = Join-Path $root ('.partial-' + $id)
    $final = Join-Path $root $id
    $env:PG_BIN = $PgBin
    if ($DataDir) { $env:RCAAS_BACKUP_DATA_DIR = (Resolve-Path -LiteralPath $DataDir).Path }
    # the default DATA_DIR, as the API resolves it from server\: server\src\data
    $defaultData = Join-Path (Split-Path -Parent $envPath) 'src\data'
    & $node (Join-Path $here 'with-env.mjs') $envPath -- $node (Join-Path $here 'backup-database.mjs') $partial $defaultData
    if ($LASTEXITCODE -ne 0) { throw "Backup failed; partial files kept in $partial." }
    Move-Item -LiteralPath $partial -Destination $final

    # every file against the manifest it wrote
    $manifest = Get-Content -LiteralPath (Join-Path $final 'manifest.json') -Raw | ConvertFrom-Json
    foreach ($p in $manifest.files.PSObject.Properties) {
        if ((Get-FileHash -LiteralPath (Join-Path $final $p.Name) -Algorithm SHA256).Hash.ToLower() -ne $p.Value.sha256) { throw "Checksum mismatch in $final\$($p.Name)." }
    }
    if ($OffsitePath) {
        $remote = Join-Path $OffsitePath $id
        if (Test-Path -LiteralPath $remote) { throw 'That backup is already off-machine; refusing to overwrite it.' }
        Copy-Item -LiteralPath $final -Destination $remote -Recurse
        foreach ($f in Get-ChildItem -LiteralPath $final -File) {
            if ((Get-FileHash -LiteralPath (Join-Path $remote $f.Name) -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash) { throw 'Off-machine copy checksum mismatch.' }
        }
    }

    # retention: only folders this script made, only after a good backup, never the newest few
    $all = @(Get-ChildItem -LiteralPath $root -Directory | Where-Object { $_.Name -match '^rcaas-\d{8}T\d{6}Z$' } | Sort-Object Name -Descending)
    $cutoff = [DateTime]::UtcNow.AddDays(-$RetentionDays)
    $removed = 0
    foreach ($old in ($all | Select-Object -Skip $KeepAtLeast)) {
        $made = [DateTime]::ParseExact($old.Name.Substring(6), 'yyyyMMddTHHmmssZ', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]'AssumeUniversal,AdjustToUniversal')
        if ($made -lt $cutoff) { Remove-Item -LiteralPath $old.FullName -Recurse -Force; $removed++ }
    }
    $size = '{0:N1} MB' -f ((Get-ChildItem -LiteralPath $final -File | Measure-Object Length -Sum).Sum / 1MB)
    $line = "$([DateTime]::UtcNow.ToString('s'))Z ok $id $size$(if ($OffsitePath) { ', off-machine copy verified' }), $removed old removed"
    Add-Content -LiteralPath $log -Value $line
    Write-Output $line
} catch {
    Add-Content -LiteralPath $log -Value "$([DateTime]::UtcNow.ToString('s'))Z FAILED $($_.Exception.Message)"
    throw
} finally {
    $lock.Dispose()
}
