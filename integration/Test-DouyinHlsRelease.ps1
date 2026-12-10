#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9]{1,32}$')][string]$InternalRoomId,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_.-]{1,64}$')][string]$WebRoomId,
    [string]$Python = 'python',
    [ValidateRange(15, 300)][int]$TimeoutSeconds = 90,
    [ValidateRange(1, 300)][int]$MinProgressSeconds = 1,
    [string]$EvidenceDir
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes
. (Join-Path $PSScriptRoot 'Test-CustomSourceRelease.ps1') -Python $Python -WindowHelpersOnly
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw "找不到 Windows 发布包：$exe" }
if (!(Get-Command $Python -ErrorAction SilentlyContinue)) { throw "找不到 Python：$Python" }
$evidence = if (![string]::IsNullOrWhiteSpace($EvidenceDir)) { [IO.Path]::GetFullPath($EvidenceDir) }; if ($evidence -and (Test-Path -LiteralPath $evidence)) { throw "证据路径已存在，拒绝覆盖：$evidence" }; if ($MinProgressSeconds -gt $TimeoutSeconds) { throw '-MinProgressSeconds 不能大于 -TimeoutSeconds' }
$previousDb = $env:RLIVE_DB_PATH; $previousLog = $env:RLIVE_HLS_DIAGNOSTIC_LOG
$dbDir = $db = $logDir = $hlsLog = $null; $ua = 'Mozilla/5.0'
$pythonCode = @'
import json, sqlite3, sys, time, urllib.error, urllib.parse, urllib.request
def fail(message): raise SystemExit(message)
try: cfg = json.load(sys.stdin)
except Exception: fail("payload invalid")
query = urllib.parse.urlencode({"type_id":"0","live_id":"1","room_id":cfg["internal_room_id"],"sec_user_id":"","version_code":"99.99.99","app_id":"6383"})
request = urllib.request.Request("https://webcast.amemv.com/webcast/room/reflow/info/?" + query, headers={**cfg["headers"], "Accept":"application/json, text/plain, */*", "Accept-Language":"zh-CN,zh;q=0.9,en;q=0.8"})
try:
    with urllib.request.urlopen(request, timeout=30) as response:
        root = json.loads(response.read().decode("utf-8-sig"))
except urllib.error.HTTPError as error:
    fail(f"reflow HTTP {error.code}")
except Exception:
    fail("reflow request failed")
try:
    try: code = int(root.get("status_code") or 0)
    except (TypeError, ValueError): fail("reflow code invalid")
    if code != 0: fail("reflow code " + str(root.get("status_code")))
    room = (root.get("data") or {}).get("room") or {}
    owner = room.get("owner") or {}
    if room.get("id_str") != cfg["internal_room_id"] or owner.get("web_rid") != cfg["web_room_id"]:
        fail("reflow room mismatch")
    try: status = int(room.get("status"))
    except (TypeError, ValueError): fail("reflow status invalid")
    if status != 2: fail("reflow not live")
    stream = room.get("stream_url"); hls = stream.get("hls_pull_url") if isinstance(stream, dict) else None
    if isinstance(hls, dict): hls = next((v for v in hls.values() if isinstance(v, str) and v.lower().startswith("http")), None)
    if not isinstance(hls, str) or not hls.lower().startswith(("http://", "https://")): fail("missing stream_url.hls_pull_url")
    with sqlite3.connect(cfg["db"], timeout=10) as database:
        database.execute("INSERT OR REPLACE INTO iptv_favorites (source_id, channel_url, channel_id, name, group_name, favorite_group_id, logo, protocol, headers, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)", (cfg["source_id"], hls, "public-live", cfg["name"], "", None, None, "hls", json.dumps(cfg["headers"], ensure_ascii=False), int(time.time() * 1000)))
except SystemExit: raise
except Exception: fail("iptv seed failed")
'@
function Get-AppPorts { @(Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -OwningProcess $script:process.Id -ErrorAction SilentlyContinue | ForEach-Object { [int]$_.LocalPort } | Sort-Object -Unique) }
function Get-ChannelFailure {
    foreach ($name in @('频道播放失败', '无法打开媒体连接')) {
        try { $null = Find-Control $name 'Name' 1; return $name } catch { if ($script:process.HasExited) { throw "应用退出 $($script:process.ExitCode)" } }
    }
    return $null
}
try {
    $dbDir = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('rlive-iptv-db-' + [guid]::NewGuid()))
    $db = Join-Path $dbDir.FullName 'rlive.db'
    $logDir = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('rlive-iptv-hls-' + [guid]::NewGuid()))
    $hlsLog = Join-Path $logDir.FullName 'hls-diagnostic.jsonl'
    $env:RLIVE_DB_PATH = $db
    $env:RLIVE_HLS_DIAGNOSTIC_LOG = $hlsLog
    Launch '' $exe; Invoke-Control 'nav-history'
    $null = Wait-ControlExists 'create-local-database' 'AutomationId' $TimeoutSeconds
    Invoke-Control 'create-local-database'
    $null = Wait-ControlExists '暂无观看记录' 'Name' $TimeoutSeconds
    $payload = [ordered]@{
        db = $db; internal_room_id = $InternalRoomId; web_room_id = $WebRoomId
        source_id = 'chinese'; name = 'PublicLive'
        headers = [ordered]@{ 'User-Agent' = $ua; 'Referer' = "https://live.douyin.com/$WebRoomId" }
    } | ConvertTo-Json -Compress -Depth 5
    $null = $payload | & $Python -c $pythonCode
    if ($LASTEXITCODE) { throw "匿名 reflow 验证或隔离收藏写入失败（Python 退出码 $LASTEXITCODE）" }
    Write-Output '匿名 reflow 核对通过，已写入隔离的 PublicLive HLS 收藏。'
    Invoke-Control 'nav-follow'
    $card = Find-Control '打开保存频道，PublicLive，来源 中文频道，分组 未分组' 'Name' $TimeoutSeconds
    $known = @(Get-AppPorts)
    Invoke-Control $card.Current.Name 'Name'
    $video = Wait-ControlExists 'iptv-native-video' 'AutomationId' $TimeoutSeconds
    $relay = @(Get-AppPorts | Where-Object { $_ -notin $known })
    if ($relay.Count -ne 1) { throw "预览监听数量异常：$($relay -join ', ')" }
    Write-Output "播放器已挂载，当前中继 $(($known.Count + $relay.Count)) 个（新增 $($relay.Count) 个）。"
    $failure = $null
    try {
        $first = $null; $last = $null; $second = $null
        $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
        do {
            if ($script:process.HasExited) { throw "应用退出 $($script:process.ExitCode)" }
            $name = $null
            try { $name = $video.Current.Name } catch {}
            if ($name -match '^频道播放器，播放位置 ([0-9]+) 秒$') {
                $current = [int]$Matches[1]; $last = $current
                if ($null -eq $first) { $first = $current }
                elseif (($current - $first) -ge $MinProgressSeconds) { $second = $current; break }
            } elseif ($null -eq $name) {
                $reason = Get-ChannelFailure
                if ($reason) { throw $reason }
            }
            Start-Sleep -Milliseconds 200
        } while ([DateTime]::UtcNow -lt $deadline)
        if ($null -eq $second) {
            $reason = Get-ChannelFailure
            if ($reason) { throw $reason }
            $firstText = if ($null -eq $first) { '无读数' } else { "$first 秒" }
            $lastText = if ($null -eq $last) { '无读数' } else { "$last 秒" }
            if ($null -eq $name) { throw "频道播放器已消失：首次 $firstText，末次 $lastText" }
            throw "媒体位置未达到 $MinProgressSeconds 秒：首次 $firstText，末次 $lastText"
        }
        if (!(Test-Path -LiteralPath $hlsLog -PathType Leaf)) { throw 'HLS 诊断日志未生成' }
        Write-Output "频道播放器位置从 $first 秒推进到 $second 秒。"
    } catch { $failure = $_ }
    (Find-Control 'iptv-player-stage').SetFocus()
    Invoke-Control 'iptv-player-back'
    $null = Wait-ControlGone 'iptv-player' 'AutomationId' $TimeoutSeconds
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    while ((Get-AppPorts) -contains $relay[0] -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 100 }
    if ((Get-AppPorts) -contains $relay[0]) { throw "返回频道列表后监听未释放：$($relay[0])" }
    Write-Output "返回频道列表后监听 $($relay[0]) 已释放。"
    if ($failure) { throw $failure }

    Stop-App
    if ($script:process -and @(Get-NetTCPConnection -State Listen -OwningProcess $script:process.Id -ErrorAction SilentlyContinue).Count -gt 0) {
        throw '应用关闭后仍有监听'
    }
} finally {
    try { Stop-App } catch {}
    $env:RLIVE_DB_PATH = $previousDb
    $env:RLIVE_HLS_DIAGNOSTIC_LOG = $previousLog
    if ($dbDir) {
        for ($i = 0; $i -lt 5 -and (Test-Path -LiteralPath $dbDir.FullName); $i++) {
            Remove-Item -LiteralPath $dbDir.FullName -Recurse -Force -ErrorAction SilentlyContinue
            Start-Sleep -Milliseconds 100
        }
        if (Test-Path -LiteralPath $dbDir.FullName) { Write-Warning "隔离库未清理：$($dbDir.FullName)" }
    }
    if ($logDir -and (Test-Path -LiteralPath $hlsLog -PathType Leaf)) {
        $kept = $hlsLog
        if ($evidence) { New-Item -ItemType Directory -Path $evidence -Force | Out-Null; Copy-Item -LiteralPath $hlsLog -Destination (Join-Path $evidence 'hls-diagnostic.jsonl'); $kept = Join-Path $evidence 'hls-diagnostic.jsonl'; Remove-Item -LiteralPath $logDir.FullName -Recurse -Force -ErrorAction SilentlyContinue }
        Write-Output "HLS 诊断日志：$kept"
    } elseif ($logDir) { Remove-Item -LiteralPath $logDir.FullName -Recurse -Force -ErrorAction SilentlyContinue }
}
