# Offline fixtures only. No live core, user configuration or network access.
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
. (Join-Path $root 'clash-core.ps1')
$dir=Join-Path ([IO.Path]::GetTempPath()) ('gha-feeds-'+[guid]::NewGuid().ToString('N'))
$null=[IO.Directory]::CreateDirectory($dir)
$env:LOCALAPPDATA=$dir
$cdir=$dir
$nodeFile=Join-Path $dir 'node.txt'
$historyFile=Join-Path $dir 'optimized.json'
$store=Join-Path $dir 'GitHubAccelerator\subscriptions.json'
function Assert($ok,$label) { if (!$ok) { throw "FAILED: $label" }; Write-Host "OK: $label" }
function B64($s) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($s)) }
function Manage($argsData) { Import-Personal (B64 (ConvertTo-Json -InputObject $argsData -Compress)) }
function Sample([int]$n,$country='JP') {
    @{name=$country; type='ss'; server="8.8.4.$n"; port=443; cipher='aes-256-gcm'; password='fixture'}
}
function Winner([int]$n,[int]$delay=100,$country='JP') {
    $route=Convert-FeedNode (Sample $n $country)
    @{id=$route.id;server=$route.server;region=$country;config=$route.config;successes=3;attempts=3;
      median=$delay;spread=20;verified=$true;checkedAt=1500000000000;samples=@($delay,$delay,$delay)}
}
function Read-History { [IO.File]::ReadAllText($historyFile)|ConvertFrom-Json }
function Request-Feed($uri,$proxy,$timeout) {
    $script:requests+=@($proxy)
    if ($script:fail -and !$proxy) { throw $script:fail }
    return $script:sampleText
}
$sampleText="mixed-port: 9999`nrules: [DIRECT]`nexternal-controller: 127.0.0.1:5555`nproxies:`n  - {name: 日本 Tokyo 01, type: ss, server: route.example.org, port: 443, cipher: aes-256-gcm, password: '007'}`n  - {name: ignored, type: unknown}"
$demo=@{action='import';group='示例订阅';file=(B64 $sampleText)}
$reply=Manage $demo
Assert ($reply.ok -and $reply.count -eq 1 -and $reply.skipped -eq 1) 'file import and unsupported rows'
$row=@(Get-Personal)[0]
Assert ($row.id -eq 'u1e165a7a29685392' -and $row.region -eq 'JP') '3.2.0 Unicode route identity preserved'
Assert ($row.config.Contains('mixed-port: 7890') -and $row.config.Contains('MATCH,Best') -and !$row.config.Contains('controller')) 'only supported proxy fields retained'
Assert ((Read-Feed $row.config)[0]['password'] -ceq '007') 'quoted value and leading zeros preserved'
$original=[IO.File]::ReadAllText($store)
$bad=$demo.Clone(); $bad.file=B64 'proxies: []'
Assert ((Manage $bad).error -eq 'unsupported' -and [IO.File]::ReadAllText($store) -ceq $original) 'failed replacement is atomic'
$bad.file=B64 'proxies: [&a {type: ss}, *a]'
Assert ((Manage $bad).error -eq 'format') 'aliases rejected'
$bad.file=B64 'proxies: [!!str abc]'
Assert ((Manage $bad).error -eq 'format') 'explicit tags rejected'
$bad.file=B64 ('x'*1048577)
Assert ((Manage $bad).error -eq 'size') 'one MiB input limit'
Write-Atomic $nodeFile $row.id
Assert ((Manage @{action='remove';group=$demo.group}).error -eq 'active') 'active group protected'
Write-Atomic $nodeFile '1'
Assert ((Manage @{action='remove';group=$demo.group}).ok -and !(Get-Personal)) 'delete inactive group'
$link=@{action='import';group='Demo';url='https://example.org/fixture'}
$requests=@(); $fail='download_timeout'
Assert ((Manage $link).ok -and ($requests -join ',') -eq 'False,True') 'direct timeout triggers local proxy'
$requests=@();$fail=''
Assert ((Manage @{action='refresh';group='Demo'}).ok -and $requests.Count -eq 1) 'refresh uses saved URL'
foreach ($reason in 'denied','certificate','redirect','size') {
    $requests=@(); $fail=$reason
    Assert ((Manage $link).error -eq $reason -and $requests.Count -eq 1) "no retry on $reason"
}
$fail='';$requests=@()
Assert ((Manage @{action='import';group='Demo';url='http://example.org'}).error -eq 'url' -and $requests.Count -eq 0) 'HTTPS only'
foreach ($kind in 'vmess','vless','trojan','hysteria2') {
    $node=Sample 1; $node.type=$kind; $node.tls='true';$node.uuid=[guid]::NewGuid().ToString();$node.servername='sample.example.org'
    $node.network='ws';$node['ws-opts']=@{path='/example';headers=@{Host='example.org'}}
    $result=Convert-FeedNode $node
    Assert ($result -and (Read-Feed $result.config)[0]['type'] -eq $kind) "roundtrip $kind"
    $node['skip-cert-verify']='true'
    Assert (!(Convert-FeedNode $node)) "skip unsupported verification setting $kind"
}
$fixture=Winner 1
Assert ($fixture.id -eq 'pb3b59187c81c5a85') '3.2.0 public node ID'
$history=@(Get-RouteHistory @{items=@($fixture)})
Assert ($history.Count -eq 1 -and $history[0].row.wins -eq 1) 'legacy items-only cache migration'
$null=Save-RouteHistory $historyFile @((Winner 1 600)) $history @($fixture.id) @($fixture)
$data=Read-History
Assert ($data.items.Count -eq 1 -and $data.items[0].wins -eq 2) 'historical wins increment'
$before=[IO.File]::ReadAllText($historyFile)
Assert (!(Save-RouteHistory $historyFile @() $history @() @()) -and [IO.File]::ReadAllText($historyFile) -ceq $before) 'no replacement on complete outage'
for ($round=1;$round -le 3;$round++) {
    $data=Read-History
    $null=Save-RouteHistory $historyFile @((Winner 2)) @(Get-RouteHistory $data) @($fixture.id) $data.items
    $data=Read-History
    Assert ($data.items.Count -eq 1 -and $data.history.Count -eq (2-[int]($round -eq 3))) "miss ${round}: grace then eviction"
}
$many=@(1..14|ForEach-Object { Winner $_ ($_*100) })
$null=Save-RouteHistory $historyFile $many @() @() @()
$data=Read-History
Assert ($data.items.Count -eq 2 -and $data.history.Count -eq 10) 'two winners and ten historical entries per region'
$fresh=@(1..50|ForEach-Object { $item=Sample $_; $item.password='rotated';$item })
$history=@(Get-RouteHistory $data)
$batch=@(Select-Candidates $fresh $history 'ALL')
Assert ($batch.Count -eq 24 -and @($batch.server|Sort-Object -Unique).Count -eq 24) '24 unique servers'
Assert ($batch[0].historical -and $batch[0].config.Contains('rotated')) 'old route with updated fields'
Assert (@(Select-Candidates $fresh $history 'JP').Count -eq 6) '6 candidates for a region'
$rows=@((Winner 1 100 'US'),(Winner 2 200 'US'),(Winner 3 300 'US'),(Winner 4 400),(Winner 5 500),(Winner 6 600))
$null=Save-RouteHistory $historyFile $rows @() @() @()
$data=Read-History
Assert (($data.items.median -join ',') -eq '100,200,400,500') 'independent slots per country'
$history=@(Get-RouteHistory $data)
$jp=@(Select-Candidates @() $history 'JP')
$null=Save-RouteHistory $historyFile @((Winner 5 90)) $history $jp.id $data.items
Assert ((((Read-History).items.median | Sort-Object) -join ',') -eq '90,100,200') 'scoped refresh keeps untouched region'
function Test-Listener { return $true }
function Get-ExitRegion { return 'TH' }
function Measure-Route($id,$raw,$proc,$port,$shared,$ms) {
    $script:deadlines+=@($ms)
    $duration=$script:samples.Dequeue()
    if (!$duration) { return @{status='timeout'} }
    return @{status='ok';latency=$duration}
}
$samples=[Collections.Queue]::new(@(0,0,480,520));$deadlines=@()
$r=Measure-Candidate (Convert-FeedNode (Sample 1)) @{HasExited=$false} 9999 @{}
Assert (!$r -and $deadlines[0] -eq 2500 -and $samples.Count -eq 3) 'new node first failure fast exit'
$r=Measure-Candidate $jp[0] @{HasExited=$false} 9999 @{}
Assert ($r.successes -eq 2 -and $r.median -eq 500 -and $r.spread -eq 40 -and $r.samples.Count -eq 3 -and $r.region -eq 'TH') 'historical retries and observed exit region'

$node=Sample 1 "🇯🇵 Japan's <1>"
$legacy = Convert-FeedNode $node 'A&B'
Assert ($legacy.id -eq 'u20a0f49534e95638' -and $legacy.region -eq 'JP') 'legacy IDs with punctuation and flags'
