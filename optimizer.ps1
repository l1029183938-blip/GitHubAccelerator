# Free feeds, selection and historical shortlist. Only the helper writes optimized.json.
function Get-FreeEntries {
    foreach ($source in 'haiwanai/free-nodes/main/sub.yaml','zhuhaiuk/free-nodes/main/clash_config.yaml') {
        $raw="https://raw.githubusercontent.com/$source"
        $cdn='https://cdn.jsdelivr.net/gh/'+$source.Replace('/main/','@main/')
        foreach ($attempt in @(@($raw,$true),@($cdn,$false),@($raw,$false))) {
            try {
                $items=Read-Feed (Request-Feed $attempt[0] $attempt[1] 5000)
                if ($items.Count) {
                    for ($i=0; $i -lt [Math]::Min(1000,$items.Count); $i++) { $items[$i] }
                    break
                }
            } catch { if ($_.Exception.Message -eq 'yaml_missing') { throw } }
        }
    }
}

function Get-RouteHistory($data) {
    $records=if ($null -ne $data.history) { $data.history } else { $data.items }
    $seen=@{}
    foreach ($old in $records) {
        if (!$old -or $seen[$old.server] -or $old.id -cnotmatch '^p[a-f0-9]{16}$') { continue }
        try {
            $items=Read-Feed $old.config
            $route=Convert-FeedNode $items[0]
            if (!$route -or $route.id -ne $old.id -or $route.server -ne $old.server) { continue }
            $attempts=if ($old.attempts) { [int]$old.attempts } else { 3 }
            if ($old.successes -lt 2 -or $old.successes -gt $attempts -or $old.median -lt 0 -or $old.spread -lt 0) { continue }
            $verified=($old.verified -eq $true -and $old.region -cmatch '^[A-Z]{2}$')
            $route.region=if ($verified) { $old.region } else { 'ZZ' }
            $route.historical=$true
            $cost=if ($null -ne $old.averageCost) { [double]$old.averageCost } else { $old.median + .25*$old.spread }
            $row=@{id=$route.id;server=$route.server;config=$route.config;region=$route.region;verified=$verified;
                successes=[int]$old.successes;attempts=$attempts;median=[int]$old.median;spread=[int]$old.spread;
                wins=[Math]::Max(1,[int]$old.wins);misses=[Math]::Max(0,[int]$old.misses);
                samples=$old.samples;checkedAt=[long]$old.checkedAt;averageCost=$cost}
            $seen[$route.server]=$true
            @{route=$route;row=$row}
        } catch { if ($_.Exception.Message -eq 'yaml_missing') { throw } }
    }
}

function Select-Balanced($rows,[int]$limit) {
    $bins=[ordered]@{}
    foreach ($row in $rows) {
        if (!$bins.Contains($row.region)) { $bins[$row.region]=[Collections.Queue]::new() }
        $bins[$row.region].Enqueue($row)
    }
    while ($limit -gt 0 -and $bins.Count) {
        foreach ($region in @($bins.Keys)) {
            $bins[$region].Dequeue()
            if (!$bins[$region].Count) { $bins.Remove($region) }
            if (--$limit -eq 0) { return }
        }
    }
}

function Select-Candidates($items,$history,$scope) {
    $limit=if ($scope -eq 'ALL') {24} else {6}
    $reserved=if ($scope -eq 'ALL') {12} else {4}
    $known=@{}; $fresh=@{}; $used=@{}; $eligible=@()
    foreach ($saved in $history) {
        $known[$saved.route.server]=$true
        if ($scope -eq 'ALL' -or $saved.route.region -eq $scope) { $eligible+=$saved.route }
    }
    foreach ($item in $items) {
        $route=Convert-FeedNode $item
        if ($route -and !$fresh[$route.id]) { $fresh[$route.id]=$route }
    }
    foreach ($route in $eligible) {
        if ($fresh[$route.id]) { $route.config=$fresh[$route.id].config }
    }
    $batch=@(Select-Balanced $eligible $reserved)
    $pool=foreach ($route in ($fresh.Values | Sort-Object { [int]($_.kind -eq 'ss') },{ Get-Random })) {
        if (!$known[$route.server] -and ($scope -eq 'ALL' -or $route.region -eq $scope)) {
            $known[$route.server]=$true
            $route
        }
    }
    $batch+=@(Select-Balanced $pool ($limit-$batch.Count))
    foreach ($route in $batch) { $used[$route.id]=$true }
    $remaining=@($eligible | Where-Object { !$used[$_.id] })
    $batch + @(Select-Balanced $remaining ($limit-$batch.Count))
}

function Measure-Candidate($route,$proc,$port,$shared) {
    $times=@(); $good=@()
    for ($i=0; $i -lt 3; $i++) {
        if ($shared.Cancelled -or $proc.HasExited) { return }
        $quick=($i -eq 0 -and !$route.historical)
        $ms=if ($quick) {2500} else {4000}
        $check=Measure-Route $route.id $route.config $proc $port $shared $ms
        if ($check.status -eq 'ok') { $times+=$check.latency; $good+=$check.latency }
        else { $times+=$null }
        if (!$good.Count -and ($quick -or $i -eq 1)) { return }
        if ($i -lt 2) { Start-Sleep -Milliseconds 100 }
    }
    if ($good.Count -lt 2 -or $proc.HasExited) { return }
    $good=@($good | Sort-Object)
    $median=if ($good.Count -eq 3) { $good[1] } else { [int][Math]::Round(($good[0]+$good[1])/2.0) }
    $region=Get-ExitRegion $port
    if (!(Test-Listener $proc $port)) { return }
    $verified=($region -cmatch '^[A-Z]{2}$' -and $region -notin 'ZZ','XX')
    if (!$verified) { $region='ZZ' }
    return @{id=$route.id;region=$region;verified=$verified;server=$route.server;config=$route.config;
        successes=$good.Count;attempts=$times.Count;median=$median;spread=($good[-1]-$good[0]);samples=$times;
        checkedAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()}
}

function Select-Winners($rows) {
    $groups=[ordered]@{}; $seen=@{}
    $sorted=$rows | Sort-Object { -$_.successes/$_.attempts },
        { .75*($_.median + .25*$_.spread) + .25*$_.averageCost },{ $_.median },{ $_.id }
    foreach ($row in $sorted) {
        if (!$groups.Contains($row.region)) { $groups[$row.region]=@() }
        if (!$seen[$row.server] -and $groups[$row.region].Count -lt 2) {
            $groups[$row.region]+=$row
            $seen[$row.server]=$true
        }
    }
    foreach ($group in $groups.Values) { $group }
}

function Save-RouteHistory($path,$passed,$history,$tested,$oldItems) {
    if (!$passed.Count) { return $false }
    $previous=@{}; $refreshed=@{}; $oldTop=@{}; $reserves=@()
    foreach ($saved in $history) { $previous[$saved.row.id]=$saved.row }
    foreach ($row in $oldItems) { $oldTop[$row.id]=$true }
    foreach ($row in $passed) {
        $old=$previous[$row.id]; $previous.Remove($row.id)
        $cost=$row.median + .25*$row.spread
        $row.misses=0; $row.wins=1+[int]$old.wins
        $row.averageCost=if ($old) { [Math]::Round(($old.averageCost+$cost)/2,2) } else { $cost }
        $refreshed[$row.region]=$true
    }
    $eligible=@($passed)
    foreach ($old in $previous.Values) {
        if ($old.id -in $tested) {
            $old.misses++
            if ($old.misses -ge 3) { continue }
        } elseif ($oldTop[$old.id] -and !$refreshed[$old.region]) { $eligible+=$old }
        $reserves+=$old
    }
    $top=@(Select-Winners $eligible)
    $savedRows=@(); $seen=@{}; $counts=@{}
    $sorted=(@($passed)+$reserves) | Sort-Object { $_.misses },{ -[Math]::Min(3,$_.wins) },
        { -$_.successes/$_.attempts },{ .75*($_.median+.25*$_.spread)+.25*$_.averageCost }
    foreach ($r in ($top+@($sorted))) {
        if (!$seen[$r.id] -and $counts[$r.region] -lt 10) {
            $counts[$r.region]++; $seen[$r.id]=$true; $savedRows+=$r
        }
    }
    Write-Atomic $path (ConvertTo-Json -InputObject @{items=$top;history=$savedRows} -Depth 8 -Compress)
    return $true
}

function Update-Optimized($scope) {
    if ($scope -eq '1') { $scope='ALL' }
    if ($scope -cnotmatch '^(ALL|[A-Z]{2})$') { throw 'unsupported_feed' }
    Initialize-Yaml
    $path=Join-Path $cdir 'optimized.json'
    $data=$null
    if (Test-Path -LiteralPath $path) {
        try { $data=[IO.File]::ReadAllText($path) | ConvertFrom-Json } catch { $data=$null }
    }
    $history=@(Get-RouteHistory $data)
    $entries=@(Get-FreeEntries)
    $batch=@(Select-Candidates $entries $history $scope)
    if (!$batch.Count) {
        if (!$entries.Count) { throw 'no_sources' }
        throw 'unsupported_feed'
    }
    $routes=@{}
    foreach ($route in $batch) { $routes[$route.id]=$route }
    $shared=[hashtable]::Synchronized(@{
        Cancelled=$false
        Done=[Collections.Concurrent.ConcurrentQueue[object]]::new()
        Active=[Collections.Concurrent.ConcurrentDictionary[string,bool]]::new()
    })
    $result=Invoke-ProbeBatch $batch.id $shared (Join-Path $PSScriptRoot 'clash-core.ps1') $routes 5
    $passed=@($result.checks | Where-Object { $_.successes -ge 2 })
    if (!(Save-RouteHistory $path $passed $history $batch.id $data.items)) { throw 'no_candidates' }
    return @{ok=$true}
}
