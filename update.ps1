# User-initiated updates only. Do not execute any files from the fetched revision.
$ErrorActionPreference = 'Stop'
function Read-Git {
    $lines = & git -C $PSScriptRoot @args
    if ($LASTEXITCODE -ne 0) { throw 'Git 操作失败，请检查网络和安装目录。' }
    return ($lines -join "`n")
}
try {
    if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot '.git'))) { throw 'ZIP 安装请使用弹窗中的下载入口。' }
    if ((Read-Git branch --show-current) -ne 'master') { throw '只支持 master 分支更新。' }
    if ((Read-Git remote get-url origin) -notmatch '^(?:https://github[.]com/|git@github[.]com:)l1029183938-blip/GitHubAccelerator(?:[.]git)?$') { throw '远程仓库与项目不符。' }
    if (Read-Git status --porcelain --untracked-files=normal) { throw '检测到本地改动，已停止更新，文件保持原样。' }
    $null = Read-Git fetch --no-tags origin refs/heads/master
    $commit = Read-Git rev-parse --verify 'FETCH_HEAD^{commit}'
    $local = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'manifest.json') -Raw -Encoding utf8 | ConvertFrom-Json
    $remote = (Read-Git show "${commit}:manifest.json") | ConvertFrom-Json
    if ([version]$remote.version -le [version]$local.version) { Write-Host '没有更高版本。'; exit 0 }
    if (Read-Git status --porcelain --untracked-files=normal) { throw '检测到本地改动，已停止更新。' }
    $null = Read-Git merge --ff-only --no-overwrite-ignore $commit
    if ((Read-Git rev-parse HEAD) -ne $commit) { throw '当前分支不能快进，已停止更新。' }
    Write-Host "已更新到 v$($remote.version)，请运行 setup.bat，然后重新加载扩展。"
} catch { Write-Host $_.Exception.Message; exit 1 }
