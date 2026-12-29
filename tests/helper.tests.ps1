# Isolated fixtures and fakes: never load or stop the installed core or listener.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$dir = Join-Path ([IO.Path]::GetTempPath()) ('gha-tests-' + [guid]::NewGuid().ToString('N'))
$null = [IO.Directory]::CreateDirectory($dir)
foreach ($f in 'clash-core.ps1','feeds.ps1','optimizer.ps1') { Copy-Item -LiteralPath (Join-Path $root $f) -Destination $dir }
$env:LOCALAPPDATA = $dir
. (Join-Path $dir 'clash-core.ps1')
$null = [IO.Directory]::CreateDirectory((Join-Path $cdir 'configs'))
function Assert($value, $label) {
    if (!$value) { throw "FAILED: $label" }
    Write-Host "OK: $label"
}
function Start-Process { throw 'unexpected process start' }
$sock = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
$sock.Start()
try {
    $own = Get-Process -Id $PID
    Assert (Test-Listener $own $sock.LocalEndpoint.Port) 'live listener matches owning PID'
    Assert (!(Test-Listener @{Id=-1;HasExited=$false} $sock.LocalEndpoint.Port)) 'different owner not accepted'
} finally { $sock.Stop() }
function Get-LocalCore { return $null }
function Stop-LocalCore($dir) { $script:stops++ }
function Start-LocalCore($dir,$port) {
    $script:starts++
    if ($script:failStart -eq $script:starts) { throw 'start_failed' }
    return @{HasExited=$true;Dir=$dir;Port=$port}
}
function Assert-Config($raw) { if ($raw.Contains('rejected')) { throw 'invalid_config' } }
function Measure-Route($id,$raw,$proc,$port) {
    $script:lastPort=$port
    $script:lastDir=$proc.Dir
    if ($id -eq $script:badRoute) { return @{id=$id;status='down';error='proxy_failed'} }
    return @{id=$id;status='ok';server=(Get-Server $raw);latency=12;error=''}
}
function New-Sample($hostName) {
    return "mixed-port: 8989`nallow-lan: false`nproxies:`n  - name: test`n    type: hysteria2`n    server: $hostName`n    port: 443`n"
}
$one = Format-Config (New-Sample 'one.example') $mainPort
$two = New-Sample 'two.example'
$remote = Join-Path $dir 'upstream'
$null = [IO.Directory]::CreateDirectory((Join-Path $remote '2'))
$src = Join-Path $remote '2\config.yaml'
$cache = Join-Path $cdir 'configs\config_2.yaml'
Write-Atomic $src $two
Write-Atomic $cfg $one
Write-Atomic $nodeFile '1'
Write-Atomic $cache (New-Sample 'saved.example')
$script:starts=0; $script:stops=0
Assert ((Get-RemoteConfig '2' $remote) -match 'mixed-port: 7890') 'normalize remote port'
Write-Atomic $src (New-Sample 'rejected.example')
$r = Invoke-RouteAction 'switch' '2' $remote
Assert (!$r.ok -and $r.error -eq 'invalid_config' -and !$stops) 'invalid candidate never stops existing core'
Write-Atomic $src $two
$script:failStart=1
$r = Invoke-RouteAction 'switch' '2' $remote
Assert (!$r.ok -and $r.rollback -eq 'ok' -and $starts -eq 2) 'startup failure restarts old route'
Assert ((Get-NodeId) -eq '1' -and [IO.File]::ReadAllText($cfg) -eq $one) 'old file and node restored'
Assert ([IO.File]::ReadAllText($cache).Contains('saved.example')) 'failed switch retains cache'
$script:badRoute='2'
$r = Invoke-RouteAction 'switch' '2' $remote
Assert (!$r.ok -and $r.rollback -eq 'ok' -and $r.check.id -eq '1') 'GitHub failure rolls back and retests old route'
$script:failStart=$starts+2
$r = Invoke-RouteAction 'switch' '2' $remote
Assert (!$r.ok -and $r.rollback -eq 'failed' -and (Get-NodeId) -eq '1') 'rollback start failure is explicit'
$script:badRoute=$null
Write-Atomic $journal (@{config=$one;node='1'} | ConvertTo-Json)
Write-Atomic $cfg $two
Write-Atomic $nodeFile '2'
Restore-Previous
Assert ((Get-NodeId) -eq '1' -and [IO.File]::ReadAllText($cfg) -eq $one) 'recover interrupted commit'
foreach ($name in 'Country.mmdb','GeoSite.dat') { Write-Atomic (Join-Path $cdir $name) 'fixture' }
$r = Invoke-RouteAction 'test' '2' $remote
Assert ($r.ok -and $lastPort -ne 7890 -and $lastDir -eq $probeDir -and [IO.File]::ReadAllText($cfg) -eq $one) 'separate inactive probe port and directory'
$r = Invoke-RouteAction 'switch' '2' $remote
Assert ($r.ok -and (Get-NodeId) -eq '2' -and $r.check.server -eq 'two.example') 'valid candidate committed'
Assert ([IO.File]::ReadAllText($cache) -eq [IO.File]::ReadAllText($cfg) -and !(Test-Path $journal)) 'committed cache and journal cleanup'
$r = Invoke-RouteAction 'update' '2' (Join-Path $dir 'missing')
Assert (!$r.ok -and $r.error -eq 'download_failed') 'explicit update cannot report cached success'
$r = Invoke-RouteAction 'reconnect' '2' (Join-Path $dir 'missing')
Assert ($r.ok -and $r.source -eq 'current') 'reconnect without download'
$r = Invoke-RouteAction 'switch' '2' (Join-Path $dir 'missing')
Assert ($r.ok -and $r.source -eq 'cache') 'offline switch uses known cache'

$bestId='p1234567890abcdef'
$bestPath=Join-Path $cdir 'optimized.json'
Write-Atomic $bestPath (@{items=@(@{id=$bestId; config=(New-Sample 'best.example'); server='best.example'; successes=3})} | ConvertTo-Json -Depth 5)
$r=Invoke-RouteAction 'switch' $bestId (Join-Path $dir 'missing')
Assert ($r.ok -and $r.source -eq 'optimized' -and (Get-NodeId) -eq $bestId) 'activate optimized route using local cache'
$state=Get-CoreState
Assert ($state.best.Count -eq 1 -and !$state.best[0].config) 'API does not expose route configuration'
Write-Atomic $bestPath '{invalid'
Assert ((Get-CoreState).node -eq $bestId) 'malformed shortlist cannot break active route'
$r=Invoke-RouteAction 'switch' '2' $remote
Assert ($r.ok -and (Get-NodeId) -eq '2') 'return to fallback with missing shortlist'

$subDir=Join-Path $dir 'GitHubAccelerator'
$null=[IO.Directory]::CreateDirectory($subDir)
$uid='u1111111111111111'
$fixture=@{id=$uid;group='Demo';name='Example';server='mine.example';config=(New-Sample 'mine.example')}
Write-Atomic (Join-Path $subDir 'subscriptions.json') (@{groups=@{Demo=@{url='https://example.org/demo';nodes=@($fixture)}}} | ConvertTo-Json -Depth 8)
$r=Invoke-RouteAction 'switch' $uid (Join-Path $dir 'missing')
Assert ($r.ok -and (Get-NodeId) -eq $uid) 'switch to a local personal route'
$state=Get-CoreState
Assert ($state.personal.Count -eq 1 -and !$state.personal[0].config -and !$state.personal[0].url) 'local helper only returns subscription metadata'
Assert (!(Test-Path (Join-Path $cdir "configs\config_$uid.yaml"))) 'no private configuration in public cache'
# Run the actual listener functions with a fake core in a separate runspace.
$helperText = [IO.File]::ReadAllText((Join-Path $root 'clash-helper.ps1'))
$head = $helperText.Substring(0,$helperText.IndexOf('$listener ='))
# Exercise the actual worker queue with fake routes, no external network or installed services.
$batchCode = (Get-Command Invoke-PersonalBatch).ScriptBlock.ToString()
$probeCode = (Get-Command Invoke-ProbeBatch).ScriptBlock.ToString()
$fakeCore = @'
$probeDir=$PSScriptRoot
function Get-Personal {
    foreach ($i in 1..16) { @{id=('u'+$i.ToString('x16'));config='fixture'} }
}
function Test-Route($id,$base,$slotDir,$raw,$shared) {
    if ($raw -ne 'fixture') {throw 'bad input'}
    $delay = if ($id.EndsWith('1')) {100} else {420}
    for ($ms=0; $ms -lt $delay -and !$shared.Cancelled; $ms+=20) { Start-Sleep -Milliseconds 20 }
    return @{id=$id;status='ok';latency=$delay;slot=(Split-Path $slotDir -Leaf)}
}
function Get-CoreState { return @{node='1';running=$true;ready=$true;port=7890} }
function Invoke-RouteAction($action,$id,$base) { Start-Sleep -Milliseconds 250; return @{ok=$true;check=@{id=$id;status='ok'}} }
'@
$fakeCore += "`nfunction Invoke-PersonalBatch {`n$batchCode`n}`nfunction Invoke-ProbeBatch {`n$probeCode`n}"
Write-Atomic (Join-Path $dir 'clash-core.ps1') $fakeCore
Write-Atomic (Join-Path $dir 'listener.ps1') $head
. (Join-Path $dir 'listener.ps1')
$snapshot=Get-CoreState
$token='a'*32
$reply=Get-Reply 'POST' "/v4/test/2/$token" $true
Assert ($reply.accepted) 'accept async action'
$busy=Get-Reply 'GET' '/v4/status' $false
Assert ($busy.busy -eq 'test') 'status remains available while busy'
$other=Get-Reply 'POST' ('/v4/switch/1/' + ('b'*32)) $true
Assert (!$other.accepted -and $other.error -eq 'busy') 'serialize distinct tasks'
Assert ($work.task.AsyncWaitHandle.WaitOne(5000)) 'worker finishes'
$reply=Get-Reply 'GET' "/v4/status?op=$token" $false
Assert ($reply.result.ok -and $reply.result.check.id -eq '2' -and !$reply.busy) 'retrieve correlated result'
$again=Get-Reply 'POST' "/v4/test/2/$token" $true
Assert ($again.accepted -and !$work) 'duplicate command is not replayed'

# Round-trip the real HTTP parser/serializer on a fresh ephemeral loopback port.
function Invoke-FixtureRequest([string]$request) {
    $server=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
    $server.Start()
    $client=[Net.Sockets.TcpClient]::new()
    try {
        $client.Connect([Net.IPAddress]::Loopback,$server.LocalEndpoint.Port)
        $client.ReceiveTimeout=2500
        $connected=$server.AcceptTcpClient()
        $stream=$client.GetStream()
        $buffer=[Text.Encoding]::ASCII.GetBytes($request+"`r`n`r`n")
        $stream.Write($buffer,0,$buffer.Length)
        try { Handle-Request $connected } finally { $connected.Dispose() }
        $response=[IO.StreamReader]::new($stream).ReadToEnd()
        return ($response -split "`r`n`r`n",2)[1] | ConvertFrom-Json
    } finally { $client.Dispose(); $server.Stop() }
}
$reply=Invoke-FixtureRequest "GET /v4/status?op=$token HTTP/1.1`r`nHost: localhost"
Assert ($reply.api -eq 4 -and $reply.result.check.id -eq '2') 'HTTP read with nested result'
$post="POST /v4/reconnect/1/$token HTTP/1.1`r`nHost: localhost"
$reply=Invoke-FixtureRequest $post
Assert (!$reply.accepted) 'no command accepted without client header'
$reply=Invoke-FixtureRequest "$post`r`nX-GHA-Client: 4"
Assert ($reply.accepted) 'HTTP command header handled'

$token='c'*32
$ids=@(1..12 | ForEach-Object { 'u'+$_.ToString('x16') })
$requestBody = $ids -join ','
$headers = "POST /v4/batch/1/$token HTTP/1.1`r`nHost: localhost`r`nX-GHA-Client: 4`r`nContent-Length: $($requestBody.Length)`r`n`r`n"
$reply = Invoke-FixtureRequest ($headers+$requestBody)
Assert ($reply.accepted) 'batch accepted through real HTTP body parser'
$clock=[Diagnostics.Stopwatch]::StartNew()
$peak=0
$partial=$false
while ($work -and $clock.ElapsedMilliseconds -lt 8000) {
    Start-Sleep -Milliseconds 40
    $status=Invoke-FixtureRequest "GET /v4/status?op=$token HTTP/1.1"
    if ($status.testing.Count -gt $peak) { $peak=$status.testing.Count }
    if ($status.checks.Count -and $status.checks.Count -lt $ids.Count) { $partial=$true }
}
Assert ($status.result.ok -and $status.result.checks.Count -eq 12) 'all personal routes completed'
Assert ($partial -and $peak -eq 4) 'partial results reach listener with four concurrent probes'
$slots=@($status.result.checks.slot | Sort-Object -Unique)
Assert ($slots.Count -eq 4 -and @($status.result.checks.id | Sort-Object -Unique).Count -eq 12) 'four isolated slots test each route once'
$token='d'*32
$reply=Get-Reply 'POST' "/v4/batch/1/$token" $true '1,2'
Assert (!$reply.accepted) 'free nodes rejected from private batch'
$reply=Get-Reply 'POST' "/v4/batch/1/$token" $true $requestBody
$clock.Restart()
while (!$work.task.IsCompleted -and !$work.progress.Done.Count -and $clock.ElapsedMilliseconds -lt 3000) { Start-Sleep -Milliseconds 25 }
$null=Get-Reply 'POST' "/v4/cancel/1/$token" $true
Assert ($work.task.AsyncWaitHandle.WaitOne(4000)) 'stop releases in-flight probes'
$status=Get-Reply 'GET' "/v4/status?op=$token" $false
Assert ($status.result.cancelled -and $status.result.checks.Count -gt 0 -and $status.result.checks.Count -lt 12) 'stop preserves partial results'
