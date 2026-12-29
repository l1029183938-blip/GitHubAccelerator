param([string]$ConfigBase = '')
$ErrorActionPreference = 'Stop'
$coreFile = Join-Path $PSScriptRoot 'clash-core.ps1'
. $coreFile
$work = $null
$results = [ordered]@{}

# A single background writer owns the core. GET only observes committed state;
# the HTTP listener stays available during downloads, probing and rollback.
function Start-Work($action,$id,$token,$payload) {
    $progress = [hashtable]::Synchronized(@{
        Cancelled=$false
        Done=[Collections.Concurrent.ConcurrentQueue[object]]::new()
        Active=[Collections.Concurrent.ConcurrentDictionary[string,bool]]::new()
    })
    $ps = [PowerShell]::Create()
    $null = $ps.AddScript({
        param($file,$action,$id,$base,$body,$shared)
        . $file
        if ($action -eq 'batch') { return Invoke-PersonalBatch ($body -split ',') $shared $file }
        if ($action -eq 'subscription') { return Import-Personal $body }
        Invoke-RouteAction $action $id $base
    }).AddArgument($coreFile).AddArgument($action).AddArgument($id).AddArgument($ConfigBase).AddArgument($payload).AddArgument($progress)
    $script:work = @{progress=$progress; ps=$ps; task=$ps.BeginInvoke(); token=$token; action=$action; id=$id}
}

function Complete-Work {
    if (!$work -or !$work.task.IsCompleted) { return }
    try {
        $out = $work.ps.EndInvoke($work.task)
        $result = $out[-1]
        if ($null -eq $result.ok) { throw 'empty_result' }
        $results[$work.token] = $result
    } catch { $results[$work.token] = @{ok=$false;error='worker_failed'} }
    finally { $work.ps.Dispose(); $script:work = $null }
    if ($results.Count -gt 12) { $results.RemoveAt(0) }
}

function Get-Reply($method,$path,$clientVersion,$body) {
    Complete-Work
    if ($method -eq 'GET' -and $path -match '^/v4/status(?:\?op=([a-f0-9]{32}))?$') {
        $token = $Matches[1]
        if (!$work) { $script:snapshot = Get-CoreState }
        $reply = $snapshot.Clone()
        $reply.api = 4
        $reply.busy = if ($work) { $work.action } else { '' }
        if ($work -and $work.action -eq 'batch' -and $token -eq $work.token) {
            $reply.checks = $work.progress.Done.ToArray()
            $reply.testing = @($work.progress.Active.Keys)
        }
        if ($token -and $results.Contains($token)) { $reply.result = $results[$token] }
        return $reply
    }
    if ($method -eq 'POST' -and $clientVersion -and $path -match '^/v4/cancel/1/([a-f0-9]{32})$') {
        if ($work -and $work.action -eq 'batch' -and $work.token -eq $Matches[1]) {
            $work.progress.Cancelled = $true
        }
        return @{accepted=$true}
    }
    if ($method -eq 'POST' -and $clientVersion -and $path -match '^/v4/(batch|switch|test|update|recover|reconnect|optimize|subscription)/([12]|[pu][a-f0-9]{16}|[A-Z]{2})/([a-f0-9]{32})$') {
        $action,$id,$token = $Matches[1],$Matches[2],$Matches[3]
        if ($id -match '^[a-z]{2}$' -and $action -ne 'optimize') { return @{accepted=$false;error='unsupported_request'} }
        if ($results.Contains($token) -or ($work -and $work.token -eq $token)) { return @{accepted=$true} }
        if ($work) { return @{accepted=$false;error='busy'} }
        if ($action -eq 'subscription' -and !$body) { return @{accepted=$false;error='invalid_body'} }
        if ($action -eq 'batch' -and ($id -ne '1' -or $body -cnotmatch '^u[a-f0-9]{16}(,u[a-f0-9]{16}){0,299}$')) {
            return @{accepted=$false;error='invalid_body'}
        }
        Start-Work $action $id $token $body
        return @{accepted=$true}
    }
    return @{error='unsupported_request'}
}

function Handle-Request($client) {
    $client.ReceiveTimeout = 1500; $client.SendTimeout = 1500
    $stream = $client.GetStream()
    $reader = [IO.StreamReader]::new($stream,[Text.Encoding]::ASCII)
    $first = $reader.ReadLine()
    if ($first -notmatch '^(GET|POST|OPTIONS) (\S+) HTTP/') { return }
    $method,$path = $Matches[1],$Matches[2]
    $version = $false; $origin = ''; $length = 0; $body = ''
    for ($i=0; $i -lt 64; $i++) {
        $line = $reader.ReadLine()
        if (!$line) { break }
        if ($line -match '^X-GHA-Client:\s*4$') { $version = $true }
        if ($line -match '^Origin:\s*(chrome-extension://[a-p]{32})$') { $origin = $Matches[1] }
        if ($line -match '^Content-Length:\s*(\d+)$') { $length = [int]$Matches[1] }
    }
    if ($method -eq 'POST' -and $path -match '^/v4/(subscription|batch)/') {
        if (!$version -or $length -lt 1 -or $length -gt 2000000) { return }
        $buf = [char[]]::new($length)
        if ($reader.ReadBlock($buf,0,$length) -ne $length) { return }
        $body = [string]::new($buf)
    }
    try {
        $value = if ($method -eq 'OPTIONS') { @{} } else { Get-Reply $method $path $version $body }
    } catch { $value = @{error='helper_failed'} }
    $json = ConvertTo-Json -InputObject $value -Compress -Depth 6
    $bytes = [Text.Encoding]::UTF8.GetBytes($json)
    $header = "HTTP/1.1 200 OK`r`nContent-Type: application/json; charset=utf-8`r`nCache-Control: no-store`r`n"
    if ($origin) {
        $header += "Access-Control-Allow-Origin: $origin`r`nAccess-Control-Allow-Methods: GET, POST, OPTIONS`r`nAccess-Control-Allow-Headers: X-GHA-Client`r`nAccess-Control-Allow-Private-Network: true`r`n"
    }
    $header += "Content-Length: $($bytes.Length)`r`nConnection: close`r`n`r`n"
    $head = [Text.Encoding]::ASCII.GetBytes($header)
    $stream.Write($head,0,$head.Length)
    $stream.Write($bytes,0,$bytes.Length)
}

$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,9877)
$listener.Start()
try {
    Stop-LocalCore $probeDir
    foreach ($n in 0..3) { Stop-LocalCore (Join-Path $probeDir "worker-$n") }
    $snapshot = Get-CoreState
    while ($true) {
        $client = $listener.AcceptTcpClient()
        try { Handle-Request $client } catch { Write-Verbose $_ } finally { $client.Dispose() }
    }
} finally { $listener.Stop() }
