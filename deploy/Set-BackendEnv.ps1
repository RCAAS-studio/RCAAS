[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$EnvFile,
    [ValidateSet('files','postgres')][string]$DocumentStore,
    [string]$DataDir,
    [string]$AssetDir,
    [ValidateSet('local','s3')][string]$AssetDriver,
    [switch]$ProductionLoopback
)
$ErrorActionPreference = 'Stop'
$file = (Resolve-Path -LiteralPath $EnvFile).Path
$text = [IO.File]::ReadAllText($file)
$entries = [ordered]@{}
if ($DocumentStore) { $entries.DOCUMENT_STORE = $DocumentStore }
if ($AssetDriver) { $entries.ASSET_DRIVER = $AssetDriver }
if ($ProductionLoopback) {
    $entries.NODE_ENV = 'production'
    $entries.HOST = '127.0.0.1'
}
foreach ($setting in ([ordered]@{DATA_DIR = $DataDir; ASSET_DIR = $AssetDir}).GetEnumerator()) {
    if (!$setting.Value) { continue }
    if ($setting.Value -notmatch '^[A-Za-z]:[\\/]' -or $setting.Value -match '[\r\n"#]') { throw "Supply a full Windows path for $($setting.Key)." }
    $entries[$setting.Key] = '"' + $setting.Value.Replace('\','/') + '"'
}
if (!$entries.Count) { throw 'Supply at least one setting.' }
$nl = if ($text.Contains("`r`n")) { "`r`n" } else { "`n" }
foreach ($pair in $entries.GetEnumerator()) {
    $line = "$($pair.Key)=$($pair.Value)"
    $pattern = '(?m)^[ \t]*(?:export[ \t]+)?' + $pair.Key + '[ \t]*=[^\r\n]*(?:\r?\n|$)'
    $text = [regex]::Replace($text, $pattern, '')
    $text = $text.TrimEnd("`r", "`n") + $nl + $line + $nl
}
if ([IO.File]::ReadAllText($file) -cne $text) {
    $temp = "$file.$([guid]::NewGuid().ToString('N')).tmp"
    $previous = "$temp.previous"
    try {
        New-Item -ItemType File -Path $temp | Out-Null
        Set-Acl -LiteralPath $temp -AclObject (Get-Acl -LiteralPath $file)
        [IO.File]::WriteAllText($temp, $text, [Text.UTF8Encoding]::new($false))
        [IO.File]::Replace($temp, $file, $previous)
    } finally {
        if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force }
        if (Test-Path -LiteralPath $previous) { Remove-Item -LiteralPath $previous -Force }
    }
}
Write-Output "Configured $($entries.Keys -join ', ')."
