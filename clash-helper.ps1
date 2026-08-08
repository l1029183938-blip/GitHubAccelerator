param([string]$ConfigBase = "")

# GitHubAccelerator helper
# 保存当前进程 PID 到文件，供卸载时使用
$pidFile = Join-Path $PSScriptRoot "clash_helper.pid"
$pid.ToString() | Out-File $pidFile -Encoding ascii

$ErrorActionPreference = "SilentlyContinue"
$cdir = Join-Path $PSScriptRoot "clash"
$cexe = Join-Path $cdir "clash.meta-windows-386.exe"
$cfg = Join-Path $cdir "config.yaml"
$info = Join-Path $cdir "node_info.json"
$cfgDir = Join-Path $cdir "configs"
if (-not (Test-Path $cfgDir)) { New-Item -ItemType Directory -Path $cfgDir -Force | Out-Null }
$script:n = 1
$script:currentFile = Join-Path $cdir "current_node.txt"
if (Test-Path $script:currentFile) {
    try { $v = [int]((Get-Content $script:currentFile -Raw).Trim()); if ($v -ge 1 -and $v -le 2) { $script:n = $v } } catch {}
}
$script:switching = $false  # 切换中标志，/status 不自动重启
if ($ConfigBase) { $script:DLBase = $ConfigBase } else { $script:DLBase = "" }
$DL = "https://www.gitlabip.xyz/Alvin9999/PAC/refs/heads/master/backup/img/1/2/ipp/clash.meta2"

function Get-NodeConfigPath($id) {
    return Join-Path $cfgDir "config_$id.yaml"
}

function Get-NodeInfoPath($id) {
    return Join-Path $cdir "node_info_$id.json"
}

function Get-LocalNodeConfig($id) {
    $nodeCfg = Get-NodeConfigPath $id
    if (Test-Path $nodeCfg) { return $nodeCfg }
    if ($id -eq "1") {
        $def = Join-Path $cdir "config.default.yaml"
        if (Test-Path $def) { return $def }
    }
    return $null
}

function Strip-Bom($path) {
    $bytes = [System.IO.File]::ReadAllBytes($path)
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
        [System.IO.File]::WriteAllBytes($path, $bytes[3..($bytes.Length-1)])
    }
}

function Test-ConfigRaw($raw) {
    if ($raw -match '(?i)<!DOCTYPE|<html|HTTP/|"error"') { return $false }
    if ($raw -notmatch '(?m)^proxies:') { return $false }
    if ($raw -notmatch '(?m)^mixed-port:\s*\d+') { return $false }
    return $true
}

function Download-File($u, $path) {
    if ($u -match '^https?://') {
        $req = [System.Net.HttpWebRequest]::Create($u)
        $req.UserAgent = "Mozilla/5.0"
        $req.Timeout = 10000
        $req.ReadWriteTimeout = 10000
        $req.Method = "GET"
        $resp = $req.GetResponse()
        try {
            $in = $resp.GetResponseStream()
            $out = [System.IO.File]::Create($path)
            try { $in.CopyTo($out) } finally { $out.Close() }
        } finally { $resp.Close() }
    } else {
        $wc = New-Object System.Net.WebClient
        $wc.Headers.Add("User-Agent", "Mozilla/5.0")
        $wc.DownloadFile($u, $path)
    }
}

function Download-Config($id, $path) {
    if ($script:DLBase) {
        $base = $script:DLBase.TrimEnd('/')
        $urls = @("$base/$id/config.yaml")
    } else {
        $urls = @("$DL/$id/config.yaml", "https://gitlab.com/free9999/ipupdate/-/raw/master/backup/img/1/2/ipp/clash.meta2/$id/config.yaml")
    }
    foreach ($u in $urls) {
        try {
            Download-File $u $path
            if ((Test-Path $path) -and (Get-Item $path).Length -gt 200) {
                $raw = Get-Content $path -Raw -Encoding UTF8
                if (Test-ConfigRaw $raw) {
                    $lines = $raw -split "`n"
                    $starts = @()
                    for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i].Trim().StartsWith("secret:")) { $starts += $i } }
                    if ($starts.Count -ge 2) { ($lines[$starts[1]..($lines.Count-1)] -join "`n") | Out-File $path -Encoding UTF8 -NoNewline }
                    return $true
                }
            }
        } catch { }
    }
    return $false
}

function Stop-Clash {
    Get-Process -Name "clash.meta-windows-386" -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep 0.3
}

function Start-Clash {
    Stop-Clash
    $p = Start-Process -FilePath $cexe -ArgumentList "-d `"$cdir`"" -WindowStyle Hidden -PassThru
    Start-Sleep 2
    return $p
}

function Get-ConfigPort($path) {
    try {
        $raw = Get-Content $path -Raw -Encoding UTF8
        if ($raw -match '(?m)^mixed-port:\s*(\d+)') { return [int]$Matches[1] }
    } catch { }
    return 7890
}

function Wait-ClashPort($proc, $port) {
    for ($i = 0; $i -lt 8; $i++) {
        if ($proc -and $proc.HasExited) { return $false }
        try {
            $conn = Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $port -State Listen -ErrorAction Stop | Where-Object { $_.OwningProcess -eq $proc.Id }
            if ($conn) { return $true }
        } catch {
            try {
                $client = New-Object System.Net.Sockets.TcpClient
                $client.Connect("127.0.0.1", $port)
                $client.Close()
                return $true
            } catch { }
        }
        Start-Sleep 1
    }
    return $false
}

function Switch-Node($id) {
    $script:switching = $true
    try {
        $tmp = Join-Path $cdir "cfg_tmp.yaml"
        $nodeCfg = Get-NodeConfigPath $id
        if (Download-Config $id $tmp) {
            Copy-Item $tmp $cfg -Force
            Copy-Item $tmp $nodeCfg -Force
            Remove-Item $tmp -Force -ErrorAction SilentlyContinue
            Strip-Bom $cfg
            Strip-Bom $nodeCfg
        } else {
            $localCfg = Get-LocalNodeConfig $id
            if (-not $localCfg) { return @{ok=$false;error="download failed"} }
            Copy-Item $localCfg $cfg -Force
            Strip-Bom $cfg
        }
        $script:n = [int]$id
        $script:n.ToString() | Out-File $script:currentFile -Encoding ascii
        $port = Get-ConfigPort $cfg
        $proc = Start-Clash
        if (-not (Wait-ClashPort $proc $port)) {
            return @{ok=$false; error="Clash failed to start on port $port"}
        }
        $srv = ""
        try {
            $raw = Get-Content $cfg -Raw -Encoding UTF8
            if ($raw -match 'server: +(\S+)') { $srv = $Matches[1].Trim('"'); $srv = $srv.Trim("'") }
        } catch {}
        $nodeInfo = @{server=$srv; location=""; latency=0; status=""}
        $nodeInfo | ConvertTo-Json | Out-File (Get-NodeInfoPath $id) -Encoding UTF8
        $nodeInfo | ConvertTo-Json | Out-File $info -Encoding UTF8
        if ($srv) {
            $geoScript = Join-Path $cdir "_geo.ps1"
            $taskFile = Join-Path $cdir "_geo_task.json"
            @{id=[int]$id; server=$srv; file=(Get-NodeInfoPath $id)} | ConvertTo-Json | Out-File $taskFile -Encoding UTF8
            Start-Process "powershell.exe" -ArgumentList "-NoProfile","-File",$geoScript,"-taskFile",$taskFile -WindowStyle Hidden
        }
        return @{ok=$true;node=[int]$id}
    } finally {
        $script:switching = $false
    }
}

function Test-Node($id) {
    $nodeCfg = Get-NodeConfigPath $id
    if (-not (Test-Path $nodeCfg)) {
        $localCfg = Get-LocalNodeConfig $id
        if ($localCfg) {
            $nodeCfg = $localCfg
        } else {
            $tmp = Join-Path $cdir "cfg_tmp_$id.yaml"
            if (-not (Download-Config $id $tmp)) { return @{ok=$false;id=[int]$id;status="down";error="download failed"} }
            Move-Item $tmp $nodeCfg -Force -ErrorAction SilentlyContinue
            Strip-Bom $nodeCfg
        }
    }
    $raw = Get-Content $nodeCfg -Raw -Encoding UTF8
    $srv = ""; $port = 0
    if ($raw -match '(?ms)^\s*-\s*name:.+?^\s*server:\s*(\S+).+?^\s*port:\s*(\d+)') {
        $srv = $Matches[1].Trim('"')
        $srv = $srv.Trim("'")
        $port = [int]$Matches[2]
    }
    if (-not $srv -or $port -le 0) { return @{ok=$false;id=[int]$id;status="down";error="invalid config"} }
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $ok = $false
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $task = $client.ConnectAsync($srv, $port)
        if ($task.Wait(4000)) { $ok = (-not $task.IsFaulted) -and ($task.Status -eq "RanToCompletion") }
        $client.Close()
    } catch { $ok = $false }
    $sw.Stop()
    if ($ok) { $lat = [int]$sw.ElapsedMilliseconds } else { $lat = 0 }
    $st = "down"
    if ($ok) { $st = "ok" }
    $location = ""
    $oldPath = Get-NodeInfoPath $id
    if (Test-Path $oldPath) {
        try { $old = Get-Content $oldPath -Raw -Encoding UTF8 | ConvertFrom-Json; if ($old.location) { $location = $old.location } } catch {}
    }
    $nodeInfo = @{id=[int]$id; server=$srv; location=$location; latency=$lat; status=$st}
    $nodeInfo | ConvertTo-Json | Out-File $oldPath -Encoding UTF8
    return @{ok=$ok; id=[int]$id; status=$st; server=$srv; port=$port; latency=$lat; location=$location}
}

# HTTP API（TCP listener，避免 http.sys 权限/平台限制）
function Send-Json($client, $json) {
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        $header = "HTTP/1.1 200 OK`r`nContent-Type: application/json; charset=utf-8`r`nAccess-Control-Allow-Origin: *`r`nAccess-Control-Allow-Methods: GET, OPTIONS`r`nAccess-Control-Allow-Headers: *`r`nAccess-Control-Allow-Private-Network: true`r`nContent-Length: $($bytes.Length)`r`nConnection: close`r`n`r`n"
        $hb = [System.Text.Encoding]::ASCII.GetBytes($header)
        $stream = $client.GetStream()
        $stream.Write($hb, 0, $hb.Length)
        $stream.Write($bytes, 0, $bytes.Length)
        $stream.Flush()
    } catch { }
}

function Handle-Request($client) {
    try {
        $stream = $client.GetStream()
        $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII)
        $requestLine = $reader.ReadLine()
        if (-not $requestLine) { return }
        $parts = $requestLine -split ' '
        if ($parts.Count -lt 2) { return }
        $method = $parts[0]
        $pathQuery = $parts[1]
        $qIdx = $pathQuery.IndexOf('?')
        if ($qIdx -ge 0) {
            $p = $pathQuery.Substring(0, $qIdx)
            $qs = $pathQuery.Substring($qIdx + 1)
        } else {
            $p = $pathQuery
            $qs = ""
        }
        while ($reader.ReadLine()) { }
        $id = ""
        if ($qs) {
            foreach ($kv in ($qs -split '&')) {
                $kv2 = $kv -split '=', 2
                if ($kv2.Count -ge 2 -and $kv2[0] -eq "id") { $id = [System.Uri]::UnescapeDataString($kv2[1]) }
            }
        }
        $json = "{}"
        if ($method -eq "OPTIONS") { $json = "{}" }
        elseif ($p -eq "/status") {
            $run = Get-Process -Name "clash.meta-windows-386" -ErrorAction SilentlyContinue
            if (-not $run) {
                if (-not $script:switching) {
                    Stop-Clash
                    Start-Process -FilePath $cexe -ArgumentList "-d `"$cdir`"" -WindowStyle Hidden
                    Start-Sleep 2
                    $run = Get-Process -Name "clash.meta-windows-386" -ErrorAction SilentlyContinue
                }
            }
            $srv = ""; $loc = ""; $lat = 0
            $infoPath = Get-NodeInfoPath $script:n
            if (-not (Test-Path $infoPath)) { $infoPath = $info }
            if (Test-Path $infoPath) {
                try { $d = Get-Content $infoPath -Raw | ConvertFrom-Json; $srv = $d.server; $loc = $d.location; $lat = $d.latency } catch {}
            }
            if (-not $srv -or $srv -eq "-") {
                try {
                    $cfgPath = $cfg
                    $nodeCfg = Get-NodeConfigPath $script:n
                    if (Test-Path $nodeCfg) { $cfgPath = $nodeCfg }
                    elseif ($script:n -eq 1 -and (Test-Path (Join-Path $cdir "config.default.yaml"))) { $cfgPath = Join-Path $cdir "config.default.yaml" }
                    $raw = Get-Content $cfgPath -Raw -Encoding UTF8
                    if ($raw -match 'server: +(\S+)') { $srv = $Matches[1].Trim('"'); $srv = $srv.Trim("'") }
                } catch {}
            }
            if (-not $lat) { $lat = 0 }
            $port = Get-ConfigPort $cfg
            $json = @{node=$script:n; running=[bool]$run; port=$port; server=$srv; location=$loc; latency=$lat} | ConvertTo-Json -Compress
        }
        elseif ($p -eq "/switch") {
            if ($id -match '^[12]$') { $r = Switch-Node $id; $json = ConvertTo-Json -InputObject $r -Compress }
            else { $json = "{`"ok`":false}" }
        }
        elseif ($p -eq "/test") {
            if ($id -match '^[12]$') { $r = Test-Node $id; $json = ConvertTo-Json -InputObject $r -Compress }
            else { $json = "{`"ok`":false}" }
        }
        Send-Json $client $json
    } catch { }
}

$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 9877)
$listener.Start()
while ($true) {
    try {
        $client = $listener.AcceptTcpClient()
        Handle-Request $client
        $client.Close()
    } catch { }
}
