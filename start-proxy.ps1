param([string]$d = '', [switch]$Stop, [switch]$Upgrade)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'clash-core.ps1')
$helperFile = Join-Path $PSScriptRoot 'clash-helper.ps1'
$log = Join-Path $env:TEMP 'GitHubAccelerator_start.log'
$endpoint = 'http://127.0.0.1:9877/v4'

function Get-LocalHelper {
    $escaped = [regex]::Escape($helperFile)
    $pattern = '(?:^|\s)-File\s+(?:"' + $escaped + '"|' + $escaped + ')(?:\s|$)'
    Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -OperationTimeoutSec 3 |
        Where-Object { $_.CommandLine -match $pattern }
}
function Get-HelperStatus {
    try { return Invoke-RestMethod -Uri "$endpoint/status" -TimeoutSec 4 -ErrorAction Stop }
    catch { return $null }
}

try {
    if (!$Stop) { Initialize-Yaml }
    $helpers = @(Get-LocalHelper)
    if ($Stop -or $Upgrade) {
        if ($helpers.Count -and (Get-HelperStatus).busy) { throw 'Helper busy. Please wait for the operation to finish and retry.' }
        foreach ($row in $helpers) {
            $proc = Get-Process -Id $row.ProcessId -ErrorAction SilentlyContinue
            if ($proc -and $proc.Path -eq $row.ExecutablePath) {
                $proc.Kill()
                if (!$proc.WaitForExit(4000)) { throw 'Helper did not exit.' }
            }
        }
        $helpers = @()
        Stop-LocalCore $probeDir
        foreach ($n in 0..4) { Stop-LocalCore (Join-Path $probeDir "worker-$n") }
    }
    if ($Stop) {
        Stop-LocalCore $cdir
        Remove-Item -LiteralPath (Join-Path $PSScriptRoot 'clash_helper.pid') -ErrorAction SilentlyContinue
        exit 0
    }
    if (!$helpers.Count) {
        $argsLine = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$helperFile`""
        $proc = Start-Process -FilePath 'powershell.exe' -ArgumentList $argsLine -WindowStyle Hidden -PassThru
    }
    $requested = $false
    $clock = [Diagnostics.Stopwatch]::StartNew()
    while ($clock.Elapsed.TotalSeconds -lt 35) {
        Start-Sleep -Milliseconds 500
        if ($proc -and $proc.HasExited) { throw 'Helper failed to start. Check port 9877.' }
        $status = Get-HelperStatus
        if ($status.api -ne 4 -or $status.busy) { continue }
        if ($status.ready -and $status.port -eq $mainPort) {
            Write-Host "Clash ready on $mainPort, Helper ready on 9877."
            exit 0
        }
        if ($requested) { throw 'Core failed to start. Check the configuration and proxy port.' }
        $token = [guid]::NewGuid().ToString('N')
        $url = "$endpoint/recover/$($status.node)/$token"
        $reply = Invoke-RestMethod -Method Post -Uri $url -Headers @{'X-GHA-Client'='4'} -TimeoutSec 5
        $requested = $reply.accepted
    }
    throw 'Timed out waiting for Helper and Clash.'
} catch {
    $message = "$(Get-Date) - $($_.Exception.Message)"
    $message | Out-File -LiteralPath $log -Append
    Write-Host "[ERROR] $message"
    exit 1
}
