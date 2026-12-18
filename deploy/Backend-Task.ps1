[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Stop','Start','Configure')][string]$Action,
    [string]$Repository = 'C:\Users\Administrator\Desktop\RCAAS',
    [string]$TaskName = 'RCAAS-Backend',
    [int]$Port = 4000
)
$ErrorActionPreference = 'Stop'
$server = (Resolve-Path -LiteralPath (Join-Path $Repository 'server')).Path
$entry = Join-Path $server 'src\index.js'
$task = Get-ScheduledTask -TaskName $TaskName -TaskPath '\'
function Get-Listeners {
    @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq $Port)
}
function Wait-ForPort([bool]$Listening) {
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        if ((@(Get-Listeners).Count -gt 0) -eq $Listening) { return $true }
        Start-Sleep -Milliseconds 250
    }
    return $false
}
if ($Action -eq 'Stop') {
    if ($task.State -eq 'Running') { Stop-ScheduledTask -InputObject $task }
    if (!(Wait-ForPort $false)) {
        foreach ($listenerProcessId in (@(Get-Listeners).OwningProcess | Sort-Object -Unique)) {
            $process = Get-CimInstance Win32_Process -Filter "ProcessId=$listenerProcessId"
            $pattern = '(?i)\s"' + [regex]::Escape($entry) + '"\s*$'
            if (!$process -or $process.Name -ne 'node.exe' -or $process.CommandLine -notmatch $pattern) {
                throw "Port $Port is held by PID $listenerProcessId. Verify the legacy task's process tree before stopping it."
            }
            Stop-Process -Id $listenerProcessId -ErrorAction Stop
        }
        if (!(Wait-ForPort $false)) { throw "Port $Port is still in use." }
    }
    if ((Get-ScheduledTask -TaskName $TaskName -TaskPath '\').State -eq 'Running') { throw "$TaskName is still running." }
    Write-Output "$TaskName is stopped and port $Port is free."
} elseif ($Action -eq 'Configure') {
    if ($task.State -eq 'Running' -or @(Get-Listeners).Count) { throw 'Stop the backend and verify the port is free first.' }
    $node = (Get-Command node.exe -CommandType Application).Source
    # The task owns node.exe directly and has an explicit working directory for dotenv.
    $arguments = '--env-file="' + (Join-Path $server '.env') + '" "' + $entry + '"'
    $taskAction = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $server
    Set-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $taskAction | Out-Null
    Write-Output "$TaskName now starts node.exe directly."
} else {
    if (@(Get-Listeners).Count) { throw "Port $Port is already in use." }
    Start-ScheduledTask -InputObject $task
    if (!(Wait-ForPort $true)) { throw "$TaskName did not open port $Port. Review Task Scheduler history and the API logs." }
    Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/health" -TimeoutSec 10
}
