$wc = New-Object System.Net.WebClient
$wc.Headers.Add('User-Agent', 'Mozilla/5.0')
$wc.Proxy = New-Object System.Net.WebProxy('http://127.0.0.1:7890')
try {
    $yaml = $wc.DownloadString('https://raw.githubusercontent.com/rtwo2/FastNodes/main/sub/protocols/hysteria2.yaml')
    Write-Host "Lines: $($yaml.Split(\"`n\").Count)"
    $yaml.Substring(0, 4000)
} catch {
    Write-Host "Failed: $($_.Exception.Message)"
}
