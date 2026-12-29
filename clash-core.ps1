# Shared by the launcher, the loopback listener and its worker runspace.
$ErrorActionPreference = 'Stop'
$cdir = Join-Path $PSScriptRoot 'clash'
$cexe = Join-Path $cdir 'clash.meta-windows-386.exe'
$cfg = Join-Path $cdir 'config.yaml'
$nodeFile = Join-Path $cdir 'current_node.txt'
$journal = Join-Path $cdir 'rollback.json'
$probeDir = Join-Path $cdir 'probe'
$mainPort = 7890
if ([Net.ServicePointManager]::SecurityProtocol -ne [Net.SecurityProtocolType]::SystemDefault) {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
}

function Write-Atomic($path, [string]$text) {
    $tmp = "$path.$([guid]::NewGuid().ToString('N')).tmp"
    try {
        [IO.File]::WriteAllText($tmp, $text, [Text.UTF8Encoding]::new($false))
        if ([IO.File]::Exists($path)) {
            [IO.File]::Replace($tmp, $path, [System.Management.Automation.Language.NullString]::Value)
        } else { [IO.File]::Move($tmp, $path) }
    } finally { if ([IO.File]::Exists($tmp)) { [IO.File]::Delete($tmp) } }
}

# Optimized routes use stable identifiers, independent of their current rank.
function Get-Optimized {
    $path = Join-Path $cdir 'optimized.json'
    if (Test-Path -LiteralPath $path) {
        try { $data = [IO.File]::ReadAllText($path) | ConvertFrom-Json -ErrorAction Stop } catch { return }
        $data.items | Where-Object { $_.id -match '^p[a-f0-9]{16}$' } | Select-Object -First 32
    }
}

function Update-Optimized($scope) {
    if ($scope -eq '1') { $scope = 'ALL' }
    if ($scope -cnotmatch '^(ALL|[A-Z]{2})$') { throw 'unsupported_feed' }
    $file = Join-Path $PSScriptRoot 'optimize.py'
    $python = Get-Command python.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (!$python -or $python.Source -match '\\WindowsApps\\') { throw 'python_missing' }
    $p = Start-Process -FilePath $python.Source -ArgumentList ('-B -E -s "' + $file + '" --region ' + $scope) -WindowStyle Hidden -PassThru
    $null = $p.Handle
    if (!$p.WaitForExit(265000)) { $p.Kill(); throw 'timeout' }
    switch ($p.ExitCode) {
        0 { return @{ok=$true} }
        2 { throw 'no_sources' }
        3 { throw 'no_candidates' }
        4 { throw 'unsupported_feed' }
        default { throw 'optimizer_failed' }
    }
}

function Get-Personal {
    $path = Join-Path $env:LOCALAPPDATA 'GitHubAccelerator\subscriptions.json'
    if (!(Test-Path -LiteralPath $path)) { return }
    try {
        $data = [IO.File]::ReadAllText($path) | ConvertFrom-Json
        foreach ($g in $data.groups.PSObject.Properties) {
            foreach ($row in $g.Value.nodes) {
                if ($row.id -cmatch '^u[a-f0-9]{16}$') {
                    $row | Add-Member -NotePropertyName online -NotePropertyValue ([bool]$g.Value.url) -Force
                    $row
                }
            }
        }
    } catch { return }
}

function Import-Personal($payload) {
    $python = Get-Command python.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (!$python -or $python.Source -match '\\WindowsApps\\') { return @{ok=$false;error='python_missing'} }
    $file = Join-Path $PSScriptRoot 'subscriptions.py'
    $start = [Diagnostics.ProcessStartInfo]::new($python.Source, ('-B -E -s "' + $file + '" ' + (Get-NodeId)))
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardInput = $true
    $start.RedirectStandardOutput = $true
    $p = [Diagnostics.Process]::Start($start)
    try {
        $p.StandardInput.Write($payload)
        $p.StandardInput.Close()
        if (!$p.WaitForExit(20000)) { $p.Kill(); return @{ok=$false;error='timeout'} }
        if ($p.ExitCode -ne 0) { return @{ok=$false;error='import_failed'} }
        return ($p.StandardOutput.ReadToEnd() | ConvertFrom-Json)
    } finally { $p.Dispose() }
}

function Get-NodeId {
    if (Test-Path -LiteralPath $nodeFile) {
        $id = [IO.File]::ReadAllText($nodeFile).Trim()
        if ($id -match '^(?:[12]|[pu][a-f0-9]{16})$') { return $id }
    }
    return '1'
}

function Get-Server($raw) {
    if ($raw -match '(?m)^\s*server:\s*([^\s#]+)') { return $Matches[1].Trim('"',"'") }
    return ''
}

function Get-LocalConfig($id) {
    if ($id -like 'u*') {
        $row = Get-Personal | Where-Object { $_.id -eq $id } | Select-Object -First 1
        if (!$row) { throw 'node_changed' }
        return $row.config
    }
    if ($id -like 'p*') {
        $row = Get-Optimized | Where-Object { $_.id -eq $id } | Select-Object -First 1
        if (!$row) { throw 'node_changed' }
        return $row.config
    }
    $path = Join-Path $cdir "configs\config_$id.yaml"
    if (Test-Path -LiteralPath $path) { return [IO.File]::ReadAllText($path) }
    if ($id -eq '1') { return [IO.File]::ReadAllText((Join-Path $cdir 'config.default.yaml')) }
    return $null
}

function Format-Config([string]$raw, $port) {
    # Validate the retained document, not a discarded prefix from upstream.
    $parts = [regex]::Split($raw, '(?m)(?=^secret:)')
    if ($parts.Count -ge 3) { $raw = $parts[-1] }
    if ($raw -notmatch '(?m)^proxies:\s*$' -or !(Get-Server $raw) -or
        $raw -match '(?i)<!doctype|<html|HTTP/|"error"' -or
        [regex]::Matches($raw,'(?m)^mixed-port:').Count -ne 1 -or
        $raw -notmatch '(?m)^mixed-port:[ \t]*\d+[ \t]*\r?$' -or
        $raw -notmatch '(?m)^allow-lan:[ \t]*false[ \t]*\r?$' -or
        $raw -match '(?m)^(tun|listeners|external-controller[^:]*|redir-port|tproxy-port|socks-port|port):') {
        throw 'invalid_config'
    }
    return [regex]::Replace($raw,'(?m)^mixed-port:[ \t]*\d+',"mixed-port: $port")
}

function Get-RemoteConfig($id, $base) {
    $urls = @("https://www.gitlabip.xyz/Alvin9999/PAC/refs/heads/master/backup/img/1/2/ipp/clash.meta2/$id/config.yaml",
              "https://gitlab.com/free9999/ipupdate/-/raw/master/backup/img/1/2/ipp/clash.meta2/$id/config.yaml")
    if ($base) { $urls = @("$($base.TrimEnd('/'))/$id/config.yaml") }
    $reason = 'download_failed'
    foreach ($url in $urls) {
        try {
            if ($url -match '^https?://') {
                $req = [Net.HttpWebRequest]::Create($url)
                $req.UserAgent = 'Mozilla/5.0'
                $req.Timeout = 6500; $req.ReadWriteTimeout = 4000
                $req.Proxy = $null
                $response = $req.GetResponse()
                try {
                    $stream = $response.GetResponseStream()
                    $buf = [byte[]]::new(1048576); $pos = 0
                    $clock = [Diagnostics.Stopwatch]::StartNew()
                    while (($count = $stream.Read($buf, $pos, $buf.Length-$pos)) -gt 0) {
                        $pos += $count
                        if ($pos -ge $buf.Length -or $clock.ElapsedMilliseconds -gt 6500) { throw 'download_failed' }
                    }
                    $raw = [Text.Encoding]::UTF8.GetString($buf,0,$pos).TrimStart([char]0xfeff)
                } finally { $response.Dispose() }
            } else { $raw = [IO.File]::ReadAllText($url) }
            return Format-Config $raw $mainPort
        } catch { if ($_.Exception.Message -eq 'invalid_config') { $reason = 'invalid_config' } }
    }
    throw $reason
}

# Match executable AND -d argument. The independent probe uses a separate data directory.
function Get-LocalCore($dir) {
    $escaped = [regex]::Escape($dir)
    $pattern = '(?:^|\s)-d\s+(?:"' + $escaped + '"|' + $escaped + ')(?:\s|$)'
    $rows = Get-CimInstance Win32_Process -Filter "Name='clash.meta-windows-386.exe'" -OperationTimeoutSec 3
    foreach ($row in $rows) {
        if ($row.ExecutablePath -eq $cexe -and $row.CommandLine -notmatch '\s-t\s' -and $row.CommandLine -match $pattern) {
            $proc = Get-Process -Id $row.ProcessId -ErrorAction SilentlyContinue
            if ($proc -and $proc.Path -eq $cexe) { return $proc }
        }
    }
}

function Stop-LocalCore($dir) {
    $proc = Get-LocalCore $dir
    if ($proc -and !$proc.HasExited) {
        $proc.Kill()
        if (!$proc.WaitForExit(4000)) { throw 'stop_failed' }
    }
}

function Test-Listener($proc,$port) {
    if (!$proc -or $proc.HasExited) { return $false }
    $listen = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.OwningProcess -eq $proc.Id -and $_.LocalAddress -in '127.0.0.1','0.0.0.0','::' }
    return [bool]$listen
}

function Get-CoreState {
    $proc = Get-LocalCore $cdir
    $raw = if (Test-Path -LiteralPath $cfg) { [IO.File]::ReadAllText($cfg) } else { '' }
    $ready = (Test-Listener $proc $mainPort) -and !(Test-Path -LiteralPath $journal)
    $best = @(Get-Optimized | Select-Object id,region,server,successes,attempts,median,spread,checkedAt,wins,verified)
    $personal = @(Get-Personal | Select-Object id,name,group,region,server,online)
    return @{ batchTest=$true; personal=$personal; subscriptions=$true; best=$best; optimizer=$true; regional=$true; node=(Get-NodeId); running=[bool]$proc; ready=$ready; port=$mainPort; server=(Get-Server $raw);
        instance=if ($proc) { "$($proc.Id):$($proc.StartTime.Ticks)" } else { '' } }
}

function Assert-Config($raw) {
    $path = Join-Path $cdir 'candidate.yaml'
    try {
        Write-Atomic $path $raw
        $start = [Diagnostics.ProcessStartInfo]::new($cexe, "-t -d `"$cdir`" -f `"$path`"")
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $p = [Diagnostics.Process]::Start($start)
        try {
            if (!$p.WaitForExit(7000)) { $p.Kill(); throw 'validation_timeout' }
            if ($p.ExitCode -ne 0) { throw 'invalid_config' }
        } finally { $p.Dispose() }
    } finally { Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue }
}

function Start-LocalCore($dir,$port,$cancel=$null) {
    $proc = Start-Process -FilePath $cexe -ArgumentList "-d `"$dir`"" -PassThru -WindowStyle Hidden
    $watch = [Diagnostics.Stopwatch]::StartNew()
    try {
        while (!$proc.HasExited -and $watch.ElapsedMilliseconds -lt 8000) {
            if ($cancel -and $cancel.Cancelled) { throw 'cancelled' }
            if (Test-Listener $proc $port) { return $proc }
            Start-Sleep -Milliseconds 200
        }
        throw 'start_failed'
    } catch {
        if (!$proc.HasExited) { $proc.Kill(); [void]$proc.WaitForExit(3000) }
        throw
    }
}

function Restore-Previous {
    if (!(Test-Path -LiteralPath $journal)) { return }
    $old = [IO.File]::ReadAllText($journal) | ConvertFrom-Json
    Stop-LocalCore $cdir
    Write-Atomic $cfg $old.config
    Write-Atomic $nodeFile $old.node
    Remove-Item -LiteralPath $journal -Force
}

function Initialize-Core {
    Restore-Previous
    if (!(Test-Path -LiteralPath $cfg)) {
        Write-Atomic $cfg ([IO.File]::ReadAllText((Join-Path $cdir 'config.default.yaml')))
        Write-Atomic $nodeFile '1'
    }
    $proc = Get-LocalCore $cdir
    if (Test-Listener $proc $mainPort) { return }
    $raw = Format-Config ([IO.File]::ReadAllText($cfg)) $mainPort
    Assert-Config $raw
    if ($proc) { Stop-LocalCore $cdir }
    Write-Atomic $cfg $raw
    $null = Start-LocalCore $cdir $mainPort
}

function Get-ExitRegion($port) {
    try {
        $request = [Net.HttpWebRequest]::Create('https://www.cloudflare.com/cdn-cgi/trace')
        $request.Proxy = [Net.WebProxy]::new("http://127.0.0.1:$port")
        $request.Timeout = 2500; $request.ReadWriteTimeout = 2500
        $request.KeepAlive = $false; $request.AllowAutoRedirect = $false
        $request.CachePolicy = [Net.Cache.RequestCachePolicy]::new([Net.Cache.RequestCacheLevel]::NoCacheNoStore)
        $request.ConnectionGroupName = [guid]::NewGuid().ToString()
        $res = $request.GetResponse()
        try {
            $reader = [IO.StreamReader]::new($res.GetResponseStream())
            for ($i=0; $i -lt 32; $i++) {
                $line = $reader.ReadLine()
                if ($null -eq $line) { break }
                if ($line -cmatch '^loc=([A-Z]{2})$' -and $Matches[1] -notin 'XX','ZZ') { return $Matches[1] }
            }
        } finally { $res.Dispose() }
    } catch { }
    return ''
}

function Measure-Route($id,$raw,$proc,$port,$cancel=$null) {
    $server = Get-Server $raw
    $check = @{ id=$id; server=$server; status='down'; latency=0; location=''; error='proxy_failed' }
    try {
        if (!(Test-Listener $proc $port)) { throw 'not_ready' }
        $request = [Net.HttpWebRequest]::Create('https://github.com/')
        $request.Method = 'HEAD'; $request.UserAgent = 'GitHubAccelerator/3.2.0'
        $request.Proxy = [Net.WebProxy]::new("http://127.0.0.1:$port")
        $request.Timeout = if ($cancel) { 4500 } else { 8000 }
        $request.ReadWriteTimeout = $request.Timeout
        $request.AllowAutoRedirect = $false; $request.KeepAlive = $false
        $request.ConnectionGroupName = [guid]::NewGuid().ToString()
        $request.CachePolicy = [Net.Cache.RequestCachePolicy]::new([Net.Cache.RequestCacheLevel]::NoCacheNoStore)
        $sw = [Diagnostics.Stopwatch]::StartNew()
        if ($cancel) {
            if ($cancel.Cancelled) { throw 'cancelled' }
            $pending = $request.GetResponseAsync()
            while (!$pending.IsCompleted) {
                if ($cancel.Cancelled -or $sw.ElapsedMilliseconds -ge $request.Timeout) {
                    $request.Abort()
                    throw 'test_timeout'
                }
                Start-Sleep -Milliseconds 50
            }
            $res = $pending.GetAwaiter().GetResult()
        } else { $res = $request.GetResponse() }
        try {
            if ([int]$res.StatusCode -ge 200 -and [int]$res.StatusCode -lt 400) {
                $check.latency = [math]::Max(1,[int]$sw.ElapsedMilliseconds)
                $check.status = 'ok'; $check.error = ''
            }
        } finally { $res.Dispose() }
        if ($check.status -eq 'ok' -and $id -notlike 'u*') {
            $check.region = Get-ExitRegion $port
        }
        if (!(Test-Listener $proc $port)) { throw 'not_ready' }
    } catch {
        $check.status = 'down'; $check.latency = 0
        if ($_.Exception.Message -eq 'test_timeout' -or $_.Exception.GetBaseException().Status -eq [Net.WebExceptionStatus]::Timeout) {
            $check.status = 'timeout'; $check.error = 'test_timeout'
        } elseif ($_.Exception.Message -eq 'not_ready') { $check.error = 'not_ready' }
    }
    $check.checkedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    return $check
}

function Test-Route($id,$base,$slotDir=$null,$privateRaw=$null,$cancel=$null) {
    if ($id -eq (Get-NodeId)) {
        return Measure-Route $id ([IO.File]::ReadAllText($cfg)) (Get-LocalCore $cdir) $mainPort $cancel
    }
    # Each parallel worker exclusively owns one probe directory and port.
    if ($slotDir) { $probeDir = $slotDir }
    $raw = if ($privateRaw) { $privateRaw } else { Get-LocalConfig $id }
    $missing = !$raw
    if ($missing) { $raw = Get-RemoteConfig $id $base }
    $socket = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0)
    $socket.Start()
    try { $port = $socket.LocalEndpoint.Port } finally { $socket.Stop() }
    $sample = Format-Config $raw $port
    $null = [IO.Directory]::CreateDirectory($probeDir)
    if (!$slotDir) { Stop-LocalCore $probeDir }
    foreach ($file in 'Country.mmdb','GeoSite.dat') {
        $dest = Join-Path $probeDir $file
        if (!(Test-Path -LiteralPath $dest)) { Copy-Item -LiteralPath (Join-Path $cdir $file) -Destination $dest }
    }
    $samplePath = Join-Path $probeDir 'config.yaml'
    $proc = $null
    try {
        Write-Atomic $samplePath $sample
        $proc = Start-LocalCore $probeDir $port $cancel
        $check = Measure-Route $id $sample $proc $port $cancel
        if ($missing -and $check.status -eq 'ok') { Write-Atomic (Join-Path $cdir "configs\config_$id.yaml") $raw }
        return $check
    } finally {
        if ($proc -and !$proc.HasExited) { $proc.Kill(); [void]$proc.WaitForExit(3000) }
        Remove-Item -LiteralPath $samplePath -Force -ErrorAction SilentlyContinue
    }
}

function Invoke-PersonalBatch($ids,$shared,$file) {
    # Read the subscription once per batch. No credentials leave the worker.
    $routes = @{}
    foreach ($row in Get-Personal) { $routes[$row.id] = $row.config }
    $jobs = [Collections.Concurrent.ConcurrentQueue[string]]::new()
    foreach ($id in $ids) { $jobs.Enqueue($id) }
    $workers = @()
    try {
        for ($n=0; $n -lt [Math]::Min(4,$ids.Count); $n++) {
            $slot = Join-Path $probeDir "worker-$n"
            $ps = [PowerShell]::Create()
            $null = $ps.AddScript({
                param($file,$jobs,$routes,$dir,$shared)
                . $file
                $id = ''
                while (!$shared.Cancelled -and $jobs.TryDequeue([ref]$id)) {
                    $shared.Active[$id] = $true
                    try {
                        if (!$routes[$id]) { throw 'node_changed' }
                        $check = Test-Route $id '' $dir $routes[$id] $shared
                    } catch {
                        $check = @{id=$id; status='down'; latency=0; error=$_.Exception.Message}
                    } finally { $null = $shared.Active.TryRemove($id,[ref]$null) }
                    if (!$shared.Cancelled) { $shared.Done.Enqueue($check) }
                }
            }).AddArgument($file).AddArgument($jobs).AddArgument($routes).AddArgument($slot).AddArgument($shared)
            $workers += @{ps=$ps;task=$ps.BeginInvoke()}
        }
        foreach ($worker in $workers) {
            $null = $worker.ps.EndInvoke($worker.task)
            if ($worker.ps.HadErrors) { throw 'worker_failed' }
        }
        return @{ok=$true; checks=$shared.Done.ToArray(); cancelled=$shared.Cancelled}
    } finally {
        $shared.Cancelled = $true
        foreach ($worker in $workers) { $worker.ps.Dispose() }
    }
}

function Switch-Route($action,$id,$base) {
    $previous = Get-NodeId
    $old = [IO.File]::ReadAllText($cfg)
    $source = 'current'
    if ($action -eq 'reconnect') { $raw = $old }
    elseif ($id -match '^[pu]') {
        if ($action -eq 'update') { throw 'node_changed' }
        $raw = Get-LocalConfig $id
        $source = 'optimized'
    }
    else {
        try { $raw = Get-RemoteConfig $id $base; $source = 'remote' }
        catch {
            if ($action -ne 'switch') { throw }
            $raw = Get-LocalConfig $id
            if (!$raw) { throw }
            $source = 'cache'
        }
    }
    $raw = Format-Config $raw $mainPort
    Assert-Config $raw
    Write-Atomic $journal (@{node=$previous;config=$old} | ConvertTo-Json -Compress)
    try {
        Stop-LocalCore $cdir
        Write-Atomic $cfg $raw
        $proc = Start-LocalCore $cdir $mainPort
        $check = Measure-Route $id $raw $proc $mainPort
        if ($check.status -ne 'ok') { throw $check.error }
        Write-Atomic $nodeFile $id
        Remove-Item -LiteralPath $journal -Force
    } catch {
        $reason = $_.Exception.Message
        $result = @{ok=$false; error=$reason; rollback='failed'}
        try {
            Restore-Previous
            $restored = Start-LocalCore $cdir $mainPort
            $result.check = Measure-Route $previous $old $restored $mainPort
            if ($result.check.status -eq 'ok') { $result.rollback = 'ok' } else { $result.rollback = 'unreachable' }
        } catch { }
        return $result
    }
    $result = @{ok=$true; check=$check; source=$source}
    if ($id -match '^[pu]') { return $result }
    try { Write-Atomic (Join-Path $cdir "configs\config_$id.yaml") $raw }
    catch { $result.warning = 'cache_failed' }
    return $result
}

function Invoke-RouteAction($action,$id,$base) {
    try {
        $null = [IO.Directory]::CreateDirectory((Join-Path $cdir 'configs'))
        if (Test-Path -LiteralPath $journal) { Initialize-Core }
        if ($action -eq 'optimize') { return Update-Optimized $id }
        if ($action -eq 'recover') { Initialize-Core; return @{ok=$true} }
        if ($action -eq 'test') {
            $check = Test-Route $id $base
            return @{ok=($check.status -eq 'ok'); check=$check; error=$check.error}
        }
        if ($action -in 'reconnect','update' -and $id -ne (Get-NodeId)) { throw 'node_changed' }
        return Switch-Route $action $id $base
    } catch { return @{ok=$false; error=$_.Exception.Message} }
}
