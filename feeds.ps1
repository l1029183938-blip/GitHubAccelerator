# Built-in YAML parser, strict per-node projection and subscription storage.
# Dot-sourced by clash-core.ps1. No external interpreter or module installation.
function Initialize-Yaml {
    if (!('YamlDotNet.Core.Parser' -as [type])) {
        try {
            $dll = Join-Path $PSScriptRoot 'vendor\YamlDotNet.dll'
            $bytes = [IO.File]::ReadAllBytes($dll)
            $sha = [Security.Cryptography.SHA256]::Create()
            try { $digest = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','') }
            finally { $sha.Dispose() }
            if ($digest -ne '4ADB2CB562A3C418C584D1203D29A1431398CE454AA92FB6272545D6ACB792CB') { throw 'checksum' }
            $null = [Reflection.Assembly]::Load($bytes)
        } catch { throw 'yaml_missing' }
    }
}

function Read-Feed([string]$text) {
    Initialize-Yaml
    if ([Text.Encoding]::UTF8.GetByteCount($text) -gt 1048576) { throw 'size' }
    $text = $text.TrimStart([char]0xfeff)
    try {
        # Reject aliases and explicit tags before building objects. Keep scalar strings
        # intact (e.g. passwords and short IDs with leading zeros).
        $parser = [YamlDotNet.Core.Parser]::new([IO.StringReader]::new($text))
        while ($parser.MoveNext()) {
            $event = $parser.Current
            if ($event -is [YamlDotNet.Core.Events.AnchorAlias] -or
                ($event -is [YamlDotNet.Core.Events.NodeEvent] -and !$event.Tag.IsEmpty)) { throw 'format' }
        }
        $reader = [YamlDotNet.Serialization.DeserializerBuilder]::new().WithMaximumRecursion(48).WithDuplicateKeyChecking().Build()
        $doc = $reader.Deserialize($text)
        if ($doc -isnot [Collections.IDictionary] -or $doc['proxies'] -isnot [Collections.IList]) { throw 'format' }
        return ,$doc['proxies']
    } catch { throw 'format' }
}

# Match the previous UTF-8 identity encoding even on PS 5.1, whose ConvertTo-Json
# also escapes HTML punctuation. Subscription names can include quotes, '&' and flags.
function Format-IdentityPart($part) {
    if ($part -is [int]) { return [string]$part }
    $text = $part.Replace('\','\\').Replace('"','\"')
    $text = [regex]::Replace($text,'[\x00-\x1f]',{
        param($m)
        switch ([int]$m.Value[0]) {
            8 { return '\b' }; 9 { return '\t' }; 10 { return '\n' }; 12 { return '\f' }; 13 { return '\r' }
            default { return ('\u{0:x4}' -f [int]$m.Value[0]) }
        }
    })
    return '"' + $text + '"'
}

function Get-RouteId([string]$identity, [string]$prefix) {
    # Preserve the first 16 hex characters of the old URL namespace UUIDv5 IDs.
    $namespace = [byte[]](0x6b,0xa7,0xb8,0x11,0x9d,0xad,0x11,0xd1,0x80,0xb4,0x00,0xc0,0x4f,0xd4,0x30,0xc8)
    $hasher = [Security.Cryptography.SHA1]::Create()
    try { $bytes = $hasher.ComputeHash([byte[]]($namespace + [Text.Encoding]::UTF8.GetBytes($identity))) }
    finally { $hasher.Dispose() }
    $bytes[6] = ($bytes[6] -band 15) -bor 80
    return $prefix + [BitConverter]::ToString($bytes,0,8).Replace('-','').ToLowerInvariant()
}

function Get-NameRegion([string]$name) {
    $flag = [regex]::Match($name,'(?:\uD83C[\uDDE6-\uDDFF]){2}')
    if ($flag.Success) { return [string][char]([int]$flag.Value[1]-0xdde6+65) + [char]([int]$flag.Value[3]-0xdde6+65) }
    $patterns = [ordered]@{
        HK='香港|Hong Kong'; JP='日本|东京|東京|Japan|Tokyo|Osaka'; TW='台湾|台灣|Taiwan'; KR='韩国|韓國|Korea';
        SG='新加坡|Singapore'; US='美国|美國|United States|\bUSA\b'; GB='英国|United Kingdom|\bUK\b';
        DE='德国|Germany'; FR='法国|France'; CA='加拿大|Canada'; AU='澳大利亚|Australia'; NL='荷兰|Netherlands';
        IN='印度(?!尼西亚)|\bIndia\b'; VN='越南|Vietnam'; RU='俄罗斯|Russia'; TH='泰国|Thailand'
    }
    foreach ($code in $patterns.Keys) {
        if ($name -match ($patterns[$code] + '|(?<![a-z])' + $code + '(?![a-z])')) { return $code }
    }
    return 'ZZ'
}

function Test-FeedHost([string]$server, [bool]$personal) {
    $ip = $null
    if ([Net.IPAddress]::TryParse($server,[ref]$ip)) {
        if ($ip.AddressFamily -ne 'InterNetwork' -or $ip.ToString() -ne $server) { return $false }
        $oct = $ip.GetAddressBytes()
        if ($oct[0] -ge 224 -or $server -match '^(0|10|127|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|169\.254|172\.(1[6-9]|2\d|3[01])|192\.(168|0\.[02]|88\.99)|198\.(1[89]|51\.100)|203\.0\.113)\.') { return $false }
        return $true
    }
    return $personal -and $server -match '^(?=.{1,253}$)(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$'
}

function Convert-FeedNode($item,[string]$group='') {
    if ($item -isnot [Collections.IDictionary] -or $item['plugin'] -or
        ($item['skip-cert-verify'] -and $item['skip-cert-verify'] -ne 'false')) { return }
    $server = ([string]$item['server']).Trim().ToLowerInvariant()
    $port = 0
    if (![int]::TryParse([string]$item['port'],[ref]$port) -or $port -lt 1 -or $port -gt 65535 -or
        !(Test-FeedHost $server ([bool]$group))) { return }
    $kind = [string]$item['type']
    $fields = [ordered]@{type=$kind;port=$port}
    if ($kind -cin 'vless','vmess') {
        $uuid = [guid]::Empty
        if ($item['tls'] -ne 'true' -or ![guid]::TryParse([string]$item['uuid'],[ref]$uuid)) { return }
        $sni = if ($item['servername']) { $item['servername'] } else { $item['sni'] }
        if ($sni -isnot [string] -or $sni -notmatch '^[a-z0-9.-]{1,253}$') { return }
        $fields.uuid = $uuid.ToString(); $fields.tls = $true; $fields.servername = $sni
        $fields.network = if ($item['network']) { [string]$item['network'] } else { 'tcp' }
        if ($kind -eq 'vmess') { $fields.cipher='auto'; $fields.alterId=0 }
        if ($fields.network -eq 'ws') {
            $ws = $item['ws-opts']
            if ($null -eq $ws) { $ws=@{} }
            if ($ws -isnot [Collections.IDictionary] -or ($ws['headers'] -and $ws['headers'] -isnot [Collections.IDictionary])) { return }
            $header = if ($ws['headers'] -and $ws['headers']['Host']) { $ws['headers']['Host'] } else { $sni }
            $path = if ($ws['path']) { $ws['path'] } else { '/' }
            if ($header -notmatch '^[a-z0-9.-]{1,253}$' -or $path -isnot [string] -or !$path.StartsWith('/')) { return }
            $fields['ws-opts']=@{path=$path;headers=@{Host=[string]$header}}
        } elseif ($fields.network -ne 'tcp') { return }
        $opts = $item['reality-opts']
        if ($opts) {
            if ($opts -isnot [Collections.IDictionary] -or $opts['public-key'] -isnot [string]) { return }
            $fields['reality-opts']=@{'public-key'=$opts['public-key'];'short-id'=[string]$opts['short-id']}
            $fields['client-fingerprint']='chrome'
            if ($item['flow'] -eq 'xtls-rprx-vision') { $fields.flow='xtls-rprx-vision' }
        }
    } elseif ($kind -cin 'ss','trojan','hysteria2') {
        if ($item['password'] -isnot [string] -or !$item['password'] -or $item['obfs']) { return }
        $fields.password=$item['password']
        if ($kind -eq 'ss') {
            if ($item['cipher'] -cnotin 'aes-128-gcm','aes-256-gcm','chacha20-ietf-poly1305','chacha20-poly1305') { return }
            $fields.cipher=$item['cipher']
        } else {
            if ($item['sni'] -is [string]) { $fields.sni=$item['sni'] }
            if ($item['alpn'] -is [Collections.IList]) { $fields.alpn=[string[]]$item['alpn'] }
        }
    } else { return }
    # JSON scalars/maps are valid YAML flow values. Only fixed keys are emitted.
    $lines = @('mixed-port: 7890','allow-lan: false','mode: rule','log-level: error','proxies:','  - name: Best',"    server: $server")
    foreach ($key in $fields.Keys) { $lines += '    ' + $key + ': ' + (ConvertTo-Json -InputObject $fields[$key] -Depth 6 -Compress) }
    $config = ($lines + @('rules:','  - MATCH,Best','')) -join "`n"
    $name = (([string]$item['name']).Trim() -replace '\s+',' ')
    if (!$name) { $name='节点' }
    $name=[regex]::Match($name,'^(?:[\ud800-\udbff][\udc00-\udfff]|[^\ud800-\udbff]){0,60}').Value
    if ($group) {
        $parts = foreach ($part in @($group,$name,$kind,$server,$port)) { Format-IdentityPart $part }
        $id = Get-RouteId ('['+($parts -join ', ')+']') 'u'
    } else { $id = Get-RouteId ("${kind}://${server}:$port") 'p' }
    return @{id=$id;name=$name;group=$group;server=$server;region=(Get-NameRegion $name);config=$config;kind=$kind}
}

function Request-Feed([uri]$uri,[bool]$viaProxy,[int]$timeoutMs) {
    if (!$uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or !$uri.Host -or $uri.UserInfo) { throw 'url' }
    Add-Type -AssemblyName System.Net.Http
    $handler=[Net.Http.HttpClientHandler]::new()
    $handler.UseProxy=$viaProxy
    if ($viaProxy) { $handler.Proxy=[Net.WebProxy]::new("http://127.0.0.1:$mainPort") }
    $handler.AllowAutoRedirect=$false
    $handler.UseCookies=$false
    $handler.AutomaticDecompression=[Net.DecompressionMethods]'GZip,Deflate'
    $client=[Net.Http.HttpClient]::new($handler)
    $client.DefaultRequestHeaders.UserAgent.ParseAdd('Clash.Meta')
    $client.MaxResponseContentBufferSize=1048576
    $client.Timeout=[TimeSpan]::FromMilliseconds($timeoutMs)
    $reply=$null
    try {
        $reply=$client.GetAsync($uri).GetAwaiter().GetResult()
        $code=[int]$reply.StatusCode
        if ($code -ge 300 -and $code -lt 400) { throw 'redirect' }
        if ($code -in 401,403,404,410) { throw 'denied' }
        if (!$reply.IsSuccessStatusCode) { throw 'http' }
        $bytes=$reply.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
        return [Text.UTF8Encoding]::new($false,$true).GetString($bytes)
    } catch {
        if ($_.Exception.Message -in 'redirect','denied','http') { throw }
        $cause=$_.Exception.GetBaseException()
        if ($cause -is [OperationCanceledException] -or $cause -is [TimeoutException]) { throw 'download_timeout' }
        if ($cause -is [Security.Authentication.AuthenticationException] -or $cause.Status -eq 'TrustFailure') { throw 'certificate' }
        if ($cause -is [Net.Http.HttpRequestException] -and $cause.Message -match '1048576') { throw 'size' }
        throw 'network'
    } finally {
        if ($reply) { $reply.Dispose() }
        $client.Dispose()
    }
}

function Get-SubscriptionText([string]$url) {
    $uri=$null
    if (![uri]::TryCreate($url,[UriKind]::Absolute,[ref]$uri) -or $uri.Scheme -ne 'https' -or $uri.UserInfo) { throw 'url' }
    try { return Request-Feed $uri $false 4000 }
    catch {
        if ($_.Exception.Message -notin 'network','download_timeout','http') { throw }
        return Request-Feed $uri $true 11000
    }
}

function Import-Personal($payload) {
    try {
        $body=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($payload)) | ConvertFrom-Json
        $group=([string]$body.group).Trim() -replace '\s+',' '
        if (!$group -or $group.Length -gt 32) { throw 'group' }
        $path=Join-Path $env:LOCALAPPDATA 'GitHubAccelerator\subscriptions.json'
        $groups=[ordered]@{}
        if (Test-Path -LiteralPath $path) {
            $store=[IO.File]::ReadAllText($path) | ConvertFrom-Json
            if ($null -eq $store.groups) { throw 'import_failed' }
            foreach ($entry in $store.groups.PSObject.Properties) { $groups[$entry.Name]=$entry.Value }
        }
        if ($groups.Contains($group) -and (Get-NodeId) -in $groups[$group].nodes.id) { throw 'active' }
        $count=0; $skipped=0
        if ($body.action -eq 'remove') {
            $groups.Remove($group)
        } else {
            if ($body.action -eq 'refresh') {
                $url=$groups[$group].url
                if (!$url) { throw 'url' }
            } elseif ($body.action -eq 'import') { $url=([string]$body.url).Trim() }
            else { throw 'import_failed' }
            if ($url) { $text=Get-SubscriptionText $url }
            else {
                $bytes=[Convert]::FromBase64String($body.file)
                if ($bytes.Length -gt 1048576) { throw 'size' }
                $text=[Text.UTF8Encoding]::new($false,$true).GetString($bytes)
            }
            $items=Read-Feed $text
            $rows=[ordered]@{}
            for ($i=0;$i -lt [Math]::Min(1000,$items.Count) -and $rows.Count -lt 100;$i++) {
                $row=Convert-FeedNode $items[$i] $group
                if ($row) { $rows[$row.id]=$row }
            }
            $count=$rows.Count; $skipped=$items.Count-$count
            if (!$count) { throw 'unsupported' }
            $groups[$group]=@{url=$url;nodes=@($rows.Values)}
        }
        $total=0
        foreach ($g in $groups.psbase.Values) { $total+=$g.nodes.Count }
        if ($groups.psbase.Count -gt 10 -or $total -gt 300) { throw 'limit' }
        $null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
        Write-Atomic $path (ConvertTo-Json -InputObject @{groups=$groups} -Depth 8 -Compress)
        return @{ok=$true;count=$count;skipped=$skipped}
    } catch {
        $code=$_.Exception.Message
        if ($code -notin 'limit','format','unsupported','size','url','active','network','download_timeout','http','denied','certificate','redirect','yaml_missing') { $code='import_failed' }
        return @{ok=$false;error=$code}
    }
}
