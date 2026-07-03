# ProxySwitch helper
$ErrorActionPreference = "SilentlyContinue"
$cdir = Join-Path $PSScriptRoot "clash"
$cexe = Join-Path $cdir "clash.meta-windows-386.exe"
$cfg = Join-Path $cdir "config.yaml"
$info = Join-Path $cdir "node_info.json"
$script:n = 1
$DL = "https://www.gitlabip.xyz/Alvin9999/PAC/refs/heads/master/backup/img/1/2/ipp/clash.meta2"

function Stop-Clash {
    Get-Process -Name "clash.meta-windows-386" -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep 0.3
}

function Start-Clash {
    Stop-Clash
    Start-Process -FilePath $cexe -ArgumentList "-d `"$cdir`"" -WindowStyle Hidden
}

function Download-Config($id, $path) {
    $urls = @("$DL/$id/config.yaml", "https://gitlab.com/free9999/ipupdate/-/raw/master/backup/img/1/2/ipp/clash.meta2/$id/config.yaml")
    foreach ($u in $urls) {
        try {
            $wc = New-Object System.Net.WebClient
            $wc.Headers.Add("User-Agent", "Mozilla/5.0")
            $wc.DownloadFile($u, $path)
            if ((Test-Path $path) -and (Get-Item $path).Length -gt 200) {
                $raw = Get-Content $path -Raw -Encoding UTF8
                $lines = $raw -split "`n"
                $starts = @()
                for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i].Trim().StartsWith("secret:")) { $starts += $i } }
                if ($starts.Count -ge 2) { ($lines[$starts[1]..($lines.Count-1)] -join "`n") | Out-File $path -Encoding UTF8 -NoNewline }
                return $true
            }
        } catch { }
    }
    return $false
}

function Switch-Node($id) {
    $tmp = Join-Path $cdir "cfg_tmp.yaml"
    if (-not (Download-Config $id $tmp)) { return @{ok=$false;error="download failed"} }
    Copy-Item $tmp $cfg -Force
    Remove-Item $tmp -Force -ErrorAction SilentlyContinue
    $bytes = [System.IO.File]::ReadAllBytes($cfg)
    if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF) { [System.IO.File]::WriteAllBytes($cfg, $bytes[3..($bytes.Length-1)]) }
    $script:n = [int]$id
    Stop-Clash; Start-Sleep 0.3; Start-Clash; Start-Sleep 2
    # 提取服务器地址，后台查归属地
    $srv = ""
    try {
        $raw = Get-Content $cfg -Raw -Encoding UTF8
        if ($raw -match 'server: +(\S+)') { $srv = $Matches[1] }
    } catch {}
    @{server=$srv;location=""} | ConvertTo-Json | Out-File $info -Encoding UTF8
    if ($srv) {
        $geoScript = Join-Path $cdir "_geo.ps1"
        $taskFile = Join-Path $cdir "_geo_task.json"
        @{server=$srv; file=$info} | ConvertTo-Json | Out-File $taskFile -Encoding UTF8
        Start-Process "powershell.exe" -ArgumentList "-NoProfile","-File",$geoScript,"-taskFile",$taskFile -WindowStyle Hidden
    }
    return @{ok=$true;node=[int]$id}
}

# HTTP API
Add-Type -AssemblyName System.Web
$l = New-Object System.Net.HttpListener
$l.Prefixes.Add("http://127.0.0.1:9877/")
try { $l.Start() } catch { exit 1 }

while ($l.IsListening) {
    try {
        $ctx = $l.GetContext()
        $req = $ctx.Request; $resp = $ctx.Response
        $resp.Headers.Add("Access-Control-Allow-Origin","*")
        $resp.ContentType = "application/json; charset=utf-8"
        $p = $req.Url.AbsolutePath
        if ($req.HttpMethod -eq "OPTIONS") { $json = "{}" }
        elseif ($p -eq "/status") {
            $run = Get-Process -Name "clash.meta-windows-386" -ErrorAction SilentlyContinue
            if (-not $run) {
                # Clash 挂了，自动重启
                Start-Process -FilePath $cexe -ArgumentList "-d `"$cdir`"" -WindowStyle Hidden
                Start-Sleep 2
                $run = Get-Process -Name "clash.meta-windows-386" -ErrorAction SilentlyContinue
            }
            $srv = ""; $loc = ""; $lat = 0
            if (Test-Path $info) {
                try { $d = Get-Content $info -Raw | ConvertFrom-Json; $srv = $d.server; $loc = $d.location; $lat = $d.latency } catch {}
            }
            if (-not $lat) { $lat = 0 }
            $json = "{`"node`":$($script:n),`"running`":$(($run -ne $null).ToString().ToLower()),`"port`":7890,`"server`":`"$srv`",`"location`":`"$loc`",`"latency`":$lat}"
        }
        elseif ($p -eq "/switch") {
            $id = $req.QueryString["id"]
            if ($id -match '^[12]$') { $r = Switch-Node $id; $json = ConvertTo-Json -InputObject $r -Compress }
            else { $json = "{`"ok`":false}" }
        }
        else { $json = "{}" }
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
        $resp.ContentLength64 = $bytes.Length
        $resp.OutputStream.Write($bytes,0,$bytes.Length)
        $resp.Close()
    } catch { }
}
$l.Stop()
