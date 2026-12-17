#Requires -Version 7.0
[CmdletBinding()]
param(
    [string] $MediaFile,
    [string] $Python = 'python',
    [string] $Ffmpeg = 'ffmpeg',
    [string] $Nsh = 'nsh',
    [string] $CargoTargetDir,
    [string] $ReleaseExe,
    [switch] $ReleaseWindow,
    [switch] $Recovery,
    [string] $EvidenceDir,
    [switch] $KeepServer
)
$ErrorActionPreference = 'Stop'
if ($Recovery -and !$ReleaseWindow) { throw '-Recovery 需要 -ReleaseWindow。' }
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$integrationDir = $PSScriptRoot
$windowsDir = [System.IO.Path]::GetFullPath((Join-Path $integrationDir '..'))
$generatedDir = Join-Path $integrationDir '.generated/iptv-media'
$rootDir = Join-Path $generatedDir 'root'
$mediaDir = Join-Path $rootDir 'media'
$retryFile = "retry-$([guid]::NewGuid()).mp4"
$retryPath = "/media/$retryFile"
$hlsDir = Join-Path $mediaDir 'hls'
$playlistPath = Join-Path $rootDir 'iptv-media.m3u8'
$serverOut = Join-Path $generatedDir 'server.out.log'
$serverErr = Join-Path $generatedDir 'server.err.log'
$port = 18914
$playlistUrl = "http://127.0.0.1:$port/iptv-media.m3u8"
$script:playerRelay = $null
$script:evidenceDirectory = $null
$script:evidenceSteps = [System.Collections.Generic.List[object]]::new()
$script:failureTree = $null
if (-not [string]::IsNullOrWhiteSpace($EvidenceDir)) {
    $script:evidenceDirectory = [System.IO.Path]::GetFullPath($EvidenceDir)
    if (Test-Path -LiteralPath $script:evidenceDirectory) {
        throw "证据路径已存在，拒绝覆盖：$script:evidenceDirectory"
    }
    New-Item -ItemType Directory -Path $script:evidenceDirectory -Force | Out-Null
}
function Wait-ForServer {
    param([System.Diagnostics.Process] $Process, [int] $LocalPort, [string] $StdErr)
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($Process.HasExited) {
            $errorText = if (Test-Path -LiteralPath $StdErr) { (Get-Content -LiteralPath $StdErr -Raw).Trim() } else { '' }
            throw "本机媒体服务提前退出（$($Process.ExitCode)）。$errorText"
        }
        $client = [System.Net.Sockets.TcpClient]::new()
        try { $client.Connect('127.0.0.1', $LocalPort); return }
        catch { Start-Sleep -Milliseconds 100 }
        finally { $client.Dispose() }
    }
    throw "等待本机媒体服务监听 127.0.0.1:$LocalPort 超时。"
}
function Get-RequestEntries {
    if (-not (Test-Path -LiteralPath $serverErr -PathType Leaf)) { return @() }
    $pattern = '"(?<method>GET|HEAD) (?<path>\S+) HTTP/[^"]+" (?<status>\d{3})'
    return @(Get-Content -LiteralPath $serverErr | ForEach-Object {
        if ($_ -match $pattern) {
            [pscustomobject]@{
                method = $Matches.method
                path = ($Matches.path -split '\?', 2)[0]
                status = [int] $Matches.status
            }
        }
    })
}
function Get-GetCount {
    param([object[]] $Entries, [scriptblock] $Match)
    return @($Entries | Where-Object { $_.method -eq 'GET' } | Where-Object -FilterScript $Match).Count
}
function Wait-ExpectedGets {
    param(
        [object[]] $Baseline,
        [object[]] $Gets,
        [int] $TimeoutSeconds = 30
    )
    $expected = @($Gets | ForEach-Object {
        [pscustomobject]@{
            Description = $_.Description
            Match = $_.Match
            Baseline = (Get-GetCount $Baseline $_.Match)
        }
    })
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $currentEntries = @(Get-RequestEntries)
        $missing = @($expected | Where-Object {
            (Get-GetCount $currentEntries $_.Match) -le $_.Baseline
        } | ForEach-Object { $_.Description })
        if ($missing.Count -eq 0) { return }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "等待媒体 GET 超时：$($missing -join '、')。本机请求日志：$serverErr"
}
function Get-AppListenPorts {
    param([int] $AppProcessId)
    return @(
        Get-NetTCPConnection -State Listen -LocalAddress '127.0.0.1' `
            -OwningProcess $AppProcessId -ErrorAction SilentlyContinue |
            ForEach-Object { [int] $_.LocalPort } |
            Sort-Object -Unique
    )
}
function Wait-AppRelayOpen {
    param([int] $AppProcessId, [int[]] $KnownPorts, [int] $TimeoutSeconds = 20)
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $newPorts = @(Get-AppListenPorts $AppProcessId | Where-Object { $_ -notin $KnownPorts })
        if ($newPorts.Count -eq 1) { return [int] $newPorts[0] }
        if ($newPorts.Count -gt 1) { throw "打开频道后出现多个本机监听端口：$($newPorts -join ', ')" }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "等待应用进程 $AppProcessId 的本机媒体中继监听超时。"
}
function Wait-AppRelayClosed {
    param([int] $AppProcessId, [int] $LocalPort, [int] $TimeoutSeconds = 15)
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        if ((Get-AppListenPorts $AppProcessId) -notcontains $LocalPort) { return }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "播放器关闭后本机媒体中继仍在监听：127.0.0.1:$LocalPort"
}
function Initialize-IptvUiaNative {
    if ('RliveIptvUiaNative' -as [type]) { return }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)]
public struct RliveIptvRect {
    public int Left, Top, Right, Bottom;
}
public static class RliveIptvUiaNative {
    [DllImport("user32.dll", SetLastError = true)] public static extern bool GetWindowRect(IntPtr hWnd, out RliveIptvRect rect);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr device, uint flags);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int command);
}
'@
}
function Get-AppFrame {
    $script:process.Refresh()
    if ($script:process.HasExited) { throw "应用已退出（$($script:process.ExitCode)）。" }
    $handle = [IntPtr]$script:process.MainWindowHandle
    if ($handle -eq [IntPtr]::Zero) { throw '应用主窗口句柄不可用。' }
    Initialize-IptvUiaNative
    $rect = [RliveIptvRect]::new()
    if (-not [RliveIptvUiaNative]::GetWindowRect($handle, [ref]$rect)) { throw '读取验收应用窗口矩形失败。' }
    $dpi = [RliveIptvUiaNative]::GetDpiForWindow($handle)
    if ($dpi -eq 0) { $dpi = 96 }
    return [pscustomobject]@{
        x = $rect.Left
        y = $rect.Top
        w = $rect.Right - $rect.Left
        h = $rect.Bottom - $rect.Top
        dpi = [int]$dpi
    }
}
function Get-Rect {
    param($Control)
    if ($null -eq $Control) { return $null }
    try {
        $rect = $Control.Current.BoundingRectangle
        if ($rect.Width -le 0 -or $rect.Height -le 0) { return $null }
        return [pscustomobject]@{ x = [int]$rect.Left; y = [int]$rect.Top; w = [int]$rect.Width; h = [int]$rect.Height }
    } catch { return $null }
}
function Find-Ui {
    param([string] $Value, [string] $Property = 'AutomationId')
    try {
        $script:process.Refresh()
        if ($script:process.HasExited -or $script:process.MainWindowHandle -eq 0) { return $null }
        $propertyId = if ($Property -eq 'Name') { [Windows.Automation.AutomationElement]::NameProperty } else { [Windows.Automation.AutomationElement]::AutomationIdProperty }
        $condition = [Windows.Automation.PropertyCondition]::new($propertyId, $Value)
        $root = [Windows.Automation.AutomationElement]::FromHandle($script:process.MainWindowHandle)
        return $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
    } catch { return $null }
}
function Test-Ui {
    param($Control)
    if ($null -eq $Control) { return $false }
    try {
        return -not $Control.Current.IsOffscreen -and $null -ne (Get-Rect $Control)
    } catch { return $false }
}
function Wait-Ui {
    param(
        [string] $Value,
        [bool] $Visible = $true,
        [int] $TimeoutSeconds = 20,
        [string] $Property = 'AutomationId'
    )
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $control = Find-Ui $Value $Property
        if ((Test-Ui $control) -eq $Visible) { return $control }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw $(if ($Visible) { "控件仍不可见：$Value" } else { "控件仍然可见：$Value" })
}
function Enter-Player {
    param([int] $TimeoutSeconds = 20)
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $script:process.Refresh()
        $handle = [IntPtr]$script:process.MainWindowHandle
        if ($handle -eq [IntPtr]::Zero) { throw '应用主窗口句柄不可用。' }
        Initialize-IptvUiaNative
        if ([RliveIptvUiaNative]::IsIconic($handle)) { $null = [RliveIptvUiaNative]::ShowWindow($handle, 9) }
        if ([RliveIptvUiaNative]::GetForegroundWindow() -ne $handle) {
            $null = [RliveIptvUiaNative]::SetForegroundWindow($handle)
            $focus = Find-Ui 'shell-titlebar'
            if ($null -ne $focus) { try { $focus.SetFocus() } catch { } }
            Start-Sleep -Milliseconds 100
            if ([RliveIptvUiaNative]::GetForegroundWindow() -ne $handle) { continue }
        }
        $player = Find-Ui 'iptv-player-stage'
        $rect = Get-Rect $player
        $frame = Get-AppFrame
        $x = if ($null -ne $rect) { $rect.x + ($rect.w / 2) } else { $frame.x + ($frame.w / 2) }
        $y = if ($null -ne $rect) { $rect.y + ($rect.h / 2) } else { $frame.y + ($frame.h / 2) }
        $x = [Math]::Max($frame.x + 4, [Math]::Min($frame.x + $frame.w - 4, $x))
        $y = [Math]::Max($frame.y + 4, [Math]::Min($frame.y + $frame.h - 4, $y))
        $null = [RliveIptvUiaNative]::SetCursorPos($x, $y)
        if ($null -ne $player) { try { $player.SetFocus() } catch { } }
        $null = [RliveIptvUiaNative]::SetCursorPos($x + 3, $y)
        Start-Sleep -Milliseconds 120
        return $player
    } while ([DateTime]::UtcNow -lt $deadline)
    throw '无法将焦点和指针移入 IPTV 播放器。'
}
function Invoke-PlayerAction {
    param([string] $AutomationId, [int] $TimeoutSeconds = 20)
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $null = Enter-Player
        $control = Find-Ui $AutomationId
        if (Test-Ui $control) {
            try {
                $pattern = $null
                if ($control.TryGetCurrentPattern([Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
                    $pattern.Invoke(); return
                }
            } catch { }
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "无法触发播放器控件 $AutomationId"
}
function Get-PlayerSnapshot {
    param([string] $Name)
    $null = Enter-Player
    $frame = Get-AppFrame
    return [pscustomobject]@{
        name = $Name
        window = $frame
        player = Get-Rect (Wait-Ui 'iptv-player-stage' $true 20)
        titlebar = Get-Rect (Find-Ui 'shell-titlebar')
        footer = Get-Rect (Find-Ui '频道信息' 'Name')
        search = Get-Rect (Find-Ui '频道搜索' 'Name')
        title = Get-Rect (Find-Ui 'iptv-player-title')
        back = Get-Rect (Find-Ui 'iptv-player-back')
        pause = Get-Rect (Find-Ui 'iptv-player-pause')
    }
}
function Save-PlayerScreenshot([string] $Name) {
    if ($null -eq $script:evidenceDirectory) { return }
    Add-Type -AssemblyName System.Drawing
    $frame = Get-AppFrame
    $image = [Drawing.Bitmap]::new($frame.w, $frame.h)
    try {
        $graphics = [Drawing.Graphics]::FromImage($image)
        try {
            $device = $graphics.GetHdc()
            try { $printed = [RliveIptvUiaNative]::PrintWindow($script:process.MainWindowHandle, $device, 2) }
            finally { $graphics.ReleaseHdc($device) }
        } finally { $graphics.Dispose() }
        if (!$printed) { throw '无法截取 IPTV 播放窗口。' }
        $image.Save((Join-Path $script:evidenceDirectory "$Name.png"))
    } finally { $image.Dispose() }
}
function Save-FailureDiagnostics {
    if ($null -eq $script:evidenceDirectory) { return }
    try {
        Save-PlayerScreenshot 'failure'
        $root = [Windows.Automation.AutomationElement]::FromHandle($script:process.MainWindowHandle)
        $all = $root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
        $script:failureTree = @($all | Select-Object -First 120 | ForEach-Object {
            [pscustomobject]@{ type = $_.Current.ControlType.ProgrammaticName; name = $_.Current.Name; id = $_.Current.AutomationId; off = $_.Current.IsOffscreen }
        })
    } catch {
        $script:failureTree = @("失败诊断不可用：$($_.Exception.Message)")
    }
}
function Save-Evidence([string] $Name, $Data = $null) {
    if ($null -eq $script:evidenceDirectory) { return }
    $script:evidenceSteps.Add([pscustomobject]@{
        name = $Name
        utc = [DateTimeOffset]::UtcNow.ToString('o')
        data = $Data
    })
}
function Write-Evidence {
    param([string] $Status, [string] $FailureText = $null)
    if ($null -eq $script:evidenceDirectory) { return }
    try {
        $summary = [pscustomobject]@{ utc = [DateTimeOffset]::UtcNow.ToString('o'); status = $Status; failure = $FailureText
            playlist_url = $playlistUrl; media_file = $MediaFile; isolated_database = $env:RLIVE_DB_PATH
            steps = @($script:evidenceSteps); failure_tree = $script:failureTree }
        $path = Join-Path $script:evidenceDirectory 'iptv-media.json'
        [System.IO.File]::WriteAllText($path, ($summary | ConvertTo-Json -Compress -Depth 12) + "`n", [System.Text.UTF8Encoding]::new($false))
        Write-Output "证据：$path"
    } catch {
        Write-Warning "写入 IPTV 媒体证据失败：$($_.Exception.Message)"
    }
}
function Wait-PlayerWidth {
    param([double] $MinimumRatio, [int] $TimeoutSeconds = 10)
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $stage = Get-Rect (Find-Ui 'iptv-player-stage')
        if ($null -ne $stage -and $stage.w -ge ((Get-AppFrame).w * $MinimumRatio)) { return }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw '播放器舞台宽度没有扩展到全屏。'
}
function Assert-Relay {
    param([int] $RelayPort, [string] $Label)
    if ((Get-AppListenPorts $script:process.Id) -notcontains $RelayPort) {
        throw "${Label}：本机媒体中继 127.0.0.1:$RelayPort 已停止监听。"
    }
}
function Assert-RectClose {
    param($Actual, $Expected, [string] $Label, [int] $Tolerance = 48)
    if ($null -eq $Actual -or $null -eq $Expected -or [Math]::Abs($Actual.x - $Expected.x) -gt $Tolerance -or
        [Math]::Abs($Actual.y - $Expected.y) -gt $Tolerance -or [Math]::Abs($Actual.w - $Expected.w) -gt $Tolerance -or
        [Math]::Abs($Actual.h - $Expected.h) -gt $Tolerance) { throw "${Label}：播放器几何未恢复。" }
}
function Wait-ReleaseMediaProgress([string] $Label) {
    $video = Wait-ControlExists 'iptv-native-video'
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    $first = $null
    do {
        $name = $video.Current.Name
        if ($name -match '^频道播放器，播放位置 (\d+) 秒$') {
            $current = [int]$Matches[1]
            if ($null -eq $first) { $first = $current } elseif ($current -gt $first) {
                Write-Output "${Label}：窗口媒体位置从 $first 秒推进至 $current 秒。"
                return
            }
        }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "${Label}：媒体位置未推进，首次读数「$first」，最后控件名称「$name」。"
}
function Invoke-PlayerChannelSwitch {
    param(
        [string] $ChannelKey,
        [string] $SearchText,
        [string] $Label,
        [object[]] $Gets
    )
    $search = Wait-Ui '搜索 IPTV 频道' $true 20 'Name'
    $search.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($SearchText)
    $channelId = "iptv-player-channel-$ChannelKey"
    $null = Wait-Ui $channelId $true 20
    $baseline = @(Get-RequestEntries)
    $knownPorts = @(Get-AppListenPorts $script:process.Id)
    $previousRelay = $script:playerRelay
    Invoke-PlayerAction $channelId
    $relayPort = Wait-AppRelayOpen $script:process.Id $knownPorts 25
    if ($null -ne $previousRelay -and $relayPort -eq $previousRelay) {
        throw "${Label}：切换后没有建立新的本机媒体中继。"
    }
    Wait-ExpectedGets $baseline $Gets
    if ($null -ne $previousRelay) {
        Wait-AppRelayClosed $script:process.Id $previousRelay
    }
    $script:playerRelay = $relayPort
    $previousText = if ($null -eq $previousRelay) { '无' } else { "127.0.0.1:$previousRelay 已释放" }
    Write-Output "$Label：播放器侧栏切台建立中继 127.0.0.1:$relayPort，旧中继 $previousText，已收到预期 GET。"
}
function Test-PlayerChannelStable {
    param([string] $ChannelKey, [string] $SearchText, [string] $Label)
    $search = Wait-Ui '搜索 IPTV 频道' $true 20 'Name'
    $search.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($SearchText)
    $channelId = "iptv-player-channel-$ChannelKey"
    $null = Wait-Ui $channelId $true 20
    $video = Wait-ControlExists 'iptv-native-video'
    $runtimeBefore = $video.GetRuntimeId() -join ','
    $portsBefore = @(Get-AppListenPorts $script:process.Id)
    $relay = $script:playerRelay
    if ($null -eq $relay -or $portsBefore -notcontains $relay) {
        throw "${Label}：同频道核对前没有找到当前中继。"
    }
    Invoke-PlayerAction $channelId
    $deadline = [DateTime]::UtcNow.AddMilliseconds(1500)
    do {
        Start-Sleep -Milliseconds 100
        $portsNow = @(Get-AppListenPorts $script:process.Id)
        $newPorts = @($portsNow | Where-Object { $_ -notin $portsBefore })
        if ($newPorts.Count -gt 0) { throw "${Label}：点击当前频道后建立了新中继 $($newPorts -join ', ')。" }
        if ($portsNow -notcontains $relay) { throw "${Label}：点击当前频道后原中继 127.0.0.1:$relay 被释放。" }
    } while ([DateTime]::UtcNow -lt $deadline)
    $videoAfter = Wait-ControlExists 'iptv-native-video'
    if (($videoAfter.GetRuntimeId() -join ',') -ne $runtimeBefore) {
        throw "${Label}：点击当前频道后媒体控件被重建。"
    }
    Wait-ReleaseMediaProgress "$Label 同频道"
    Write-Output "${Label}：点击当前频道未重建媒体控件，中继 127.0.0.1:$relay 保持，进度继续推进。"
}
function Test-ReleaseRecovery {
    $brokenId = (Find-ChannelByName '失效测试频道').Current.AutomationId
    $sample = Join-Path $mediaDir 'sample.mp4'
    $retryMedia = Join-Path $mediaDir $retryFile
    $knownPorts = @(Get-AppListenPorts $script:process.Id)
    $baseline = @(Get-RequestEntries)
    $failedGet = { $_.path -eq $retryPath -and $_.status -eq 404 }
    $restoredGet = { $_.path -eq $retryPath -and $_.status -eq 200 }

    Invoke-Control $brokenId
    $null = Wait-ControlNamePrefix 'iptv-player-recovering' '正在重新连接频道… 第 1 次' 15
    Copy-Item -LiteralPath $sample -Destination $retryMedia
    Wait-ExpectedGets $baseline @(
        @{ Description = '失效媒体返回 404'; Match = $failedGet },
        @{ Description = '无手动操作时恢复返回 200'; Match = $restoredGet }
    )
    $relay = Wait-AppRelayOpen $script:process.Id $knownPorts
    Wait-ReleaseMediaProgress '自动恢复'
    $null = Wait-Ui 'iptv-player-recovering' $false 10
    Invoke-PlayerAction 'iptv-player-back'
    Wait-AppRelayClosed $script:process.Id $relay
    Save-Evidence 'automatically-recovered' @{ port = $relay; returned_and_released = $true }

    Remove-Item -LiteralPath $retryMedia
    Invoke-Control $brokenId
    $null = Wait-ControlNamePrefix 'iptv-player-recovering' '正在重新连接频道… 第 1 次' 15
    $second = Wait-ControlNamePrefix 'iptv-player-recovering' '正在重新连接频道… 第 2 次' 10
    $recovering = Get-Rect $second
    Save-PlayerScreenshot 'reconnecting'
    $notice = Get-Rect (Wait-Ui 'iptv-player-connection-error' $true 15)
    $null = Wait-Ui 'iptv-player-retry' $true 5
    $stage = Get-Rect (Wait-Ui 'iptv-player-stage' $true 5)
    Save-PlayerScreenshot 'reconnect-exhausted'
    $expected = [pscustomobject]@{ x = $stage.x + 10.8; y = $stage.y + $stage.h - 99.2; w = $stage.w - 21.6; h = 41.6 }
    if ((Get-AppFrame).dpi -eq 96) { Assert-RectClose $notice $expected '旧版错误栏' 1 }
    $remaining = @(Get-AppListenPorts $script:process.Id | Where-Object { $_ -notin $knownPorts })
    if ($remaining.Count) { throw '重连耗尽后仍有媒体中继监听。' }
    Save-Evidence 'exhausted-after-two-retries' @{ stage = $stage; notice = $notice; recovering = $recovering }

    $baseline = @(Get-RequestEntries)
    Copy-Item -LiteralPath $sample -Destination $retryMedia
    Invoke-PlayerAction 'iptv-player-retry'
    Wait-ExpectedGets $baseline @(@{ Description = '手动重连成功'; Match = $restoredGet })
    $relay = Wait-AppRelayOpen $script:process.Id $knownPorts
    Wait-ReleaseMediaProgress '耗尽后手动重连'
    Invoke-PlayerAction 'iptv-player-back'
    Wait-AppRelayClosed $script:process.Id $relay
    Save-Evidence 'manual-recovery' @{ port = $relay; returned_and_released = $true }

    Remove-Item -LiteralPath $retryMedia
    Invoke-Control $brokenId
    $null = Wait-ControlNamePrefix 'iptv-player-recovering' '正在重新连接频道… 第 1 次' 15
    Invoke-Control 'iptv-player-back'
    $null = Wait-Ui 'iptv-player-stage' $false 5
    $failedBefore = Get-GetCount @(Get-RequestEntries) $failedGet
    Start-Sleep -Milliseconds 1300
    if ((Get-GetCount @(Get-RequestEntries) $failedGet) -ne $failedBefore -or
        @(Get-AppListenPorts $script:process.Id | Where-Object { $_ -notin $knownPorts }).Count) {
        throw '离开播放器后仍发生自动重连。'
    }
    Save-Evidence 'cancelled-on-leave'
    Write-Output '发布窗口已验证 IPTV 自动恢复、两次重连耗尽、手动恢复和离页取消。'
}
function Test-ReleaseWindowMedia {
    param([string] $Executable)
    if ([string]::IsNullOrWhiteSpace($env:RLIVE_DB_PATH)) {
        throw '发布窗口验收缺少隔离数据库路径。'
    }
    $releaseDb = $env:RLIVE_DB_PATH
    New-Item -ItemType Directory -Path (Split-Path $releaseDb) -Force | Out-Null
    Write-Output "发布版窗口：$Executable"
    Write-Output "隔离 SQLite：$releaseDb"
    Launch '' $Executable
    try {
        $null = Wait-ControlExists 'nav-history' 'AutomationId' 30
        Invoke-Control 'nav-history'
        $null = Wait-ControlExists 'create-local-database' 'AutomationId' 30
        Invoke-Control 'create-local-database'
        $null = Wait-ControlExists '暂无观看记录' 'Name' 30
        $null = Wait-ControlExists 'nav-iptv' 'AutomationId' 30
        Invoke-Control 'nav-iptv'
        Invoke-Control 'iptv-edit-custom-source'
        $field = Find-Control 'iptv-custom-source-url'
        $field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($playlistUrl)
        Invoke-Control '保存地址' 'Name'
        $null = Wait-ControlExists 'iptv-source-custom' 'AutomationId' 30
        Invoke-Control 'iptv-source-custom'
        if ($Recovery) { Test-ReleaseRecovery; return }
        $channelKeys = @{}
        foreach ($channelName in @('集成测试频道', '带头频道', '带头 HLS 频道')) {
            $channel = Find-ChannelByName $channelName 40
            $channelId = $channel.Current.AutomationId
            if (!$channelId.StartsWith('iptv-channel-', [StringComparison]::Ordinal)) {
                throw "频道控件标识无效：$channelName -> $channelId"
            }
            $channelKeys[$channelName] = $channelId.Substring('iptv-channel-'.Length)
        }
        if (@($channelKeys.Values | Sort-Object -Unique).Count -ne 3) {
            throw '自定义播放列表的三个频道没有分别出现。'
        }

        $broken = Find-ChannelByName '失效测试频道' 40
        $brokenId = $broken.Current.AutomationId
        $baseline = @(Get-RequestEntries)
        $knownPorts = @(Get-AppListenPorts $script:process.Id)
        Invoke-Control $brokenId
        $null = Wait-Ui 'IPTV 播放页' $true 30 'Name'
        Wait-ExpectedGets $baseline @(@{
            Description = '失效 MP4 返回 404'
            Match = { $_.path -eq $retryPath -and $_.status -eq 404 }
        })
        Write-Output '失效 MP4：已确认上游 GET 返回 404。'
        $null = Wait-Ui 'iptv-player-retry' $true 20
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        do {
            $remaining = @(Get-AppListenPorts $script:process.Id | Where-Object { $_ -notin $knownPorts })
            if (!$remaining.Count) { break }
            Start-Sleep -Milliseconds 100
        } while ([DateTime]::UtcNow -lt $deadline)
        if ($remaining.Count) { throw '播放器报告播放失败后仍有新增中继监听。' }
        $baseline = @(Get-RequestEntries)
        Copy-Item -LiteralPath (Join-Path $mediaDir 'sample.mp4') -Destination (Join-Path $mediaDir $retryFile)
        Invoke-PlayerAction 'iptv-player-retry'
        Wait-ExpectedGets $baseline @(@{
            Description = '同一 MP4 重试返回 200'
            Match = { $_.path -eq $retryPath -and $_.status -eq 200 }
        })
        $null = Wait-Ui 'iptv-player-retry' $false 20
        $retryPort = Wait-AppRelayOpen $script:process.Id $knownPorts
        Wait-ReleaseMediaProgress '原位重试 MP4'
        $script:playerRelay = $retryPort
        Write-Output "同一频道原位重试：旧中继已释放，重试 GET 返回 200，播放器内重试按钮消失，新中继 127.0.0.1:$retryPort 已接入。"
        Invoke-PlayerChannelSwitch -ChannelKey $channelKeys['集成测试频道'] `
            -SearchText '集成测试频道' -Label '普通 MP4' -Gets @(
            @{ Description = '普通 MP4 媒体文件'; Match = { $_.path -eq '/media/sample.mp4' -and $_.status -eq 200 } }
        )
        Invoke-PlayerChannelSwitch -ChannelKey $channelKeys['带头频道'] `
            -SearchText '带头频道' -Label '带头 MP4' -Gets @(
            @{ Description = '带头 MP4 入口重定向'; Match = { $_.path -eq '/media/header-channel.mp4' -and $_.status -eq 302 } }
            @{ Description = '带头 MP4 媒体文件'; Match = { $_.path -eq '/media/protected.mp4' -and $_.status -eq 200 } }
        )
        Test-PlayerChannelStable -ChannelKey $channelKeys['带头频道'] -SearchText '带头频道' -Label '带头 MP4'
        Invoke-PlayerAction 'iptv-player-pause'
        Write-Output '带头 MP4 已暂停，保持同一播放会话进行全屏与切台验收。'
        $relayPort = [int]$script:playerRelay
        $frame = Get-AppFrame
        if ($frame.dpi -ne 96) { throw "发布版窗口验收要求 96 DPI，当前为 $($frame.dpi)。" }
        if ($frame.w -lt 1200) { throw "发布版窗口验收要求默认宽度约 1280，当前窗口宽度为 $($frame.w)。" }
        $windowed = Get-PlayerSnapshot 'windowed'
        Save-Evidence 'windowed' $windowed
        Write-Output "窗口环境：$($frame.w)x$($frame.h) @ $($frame.dpi) DPI。"
        Invoke-PlayerAction 'iptv-player-window-fill'
        $null = Wait-Ui 'sidebar-primary' $false 10
        $null = Wait-Ui 'IPTV 频道侧栏' $false 10 'Name'
        $null = Wait-Ui 'shell-titlebar' $true 10
        Wait-PlayerWidth 0.9 10
        $windowFill = Get-PlayerSnapshot 'window-fill'
        if ($null -eq $windowFill.titlebar) { throw '窗口全屏没有保留标题栏。' }
        if ($windowFill.player.y -lt ($windowFill.titlebar.y - 8)) { throw '窗口全屏的播放器没有位于标题栏下方。' }
        if (($windowFill.titlebar.y + $windowFill.titlebar.h) -gt ($windowFill.player.y + 8)) { throw '窗口全屏的标题栏与播放器重叠。' }
        Assert-Relay $relayPort '窗口全屏'
        Save-Evidence 'window-fill' $windowFill
        Write-Output "窗口全屏：全局导航与频道侧栏隐藏，标题栏保留；舞台宽 $($windowFill.player.w)，中继 127.0.0.1:$relayPort 未变。"
        Invoke-PlayerAction 'iptv-player-window-fill'
        $null = Wait-Ui 'shell-titlebar' $true 10
        $null = Wait-Ui 'sidebar-primary' $true 10
        $null = Wait-Ui 'IPTV 频道侧栏' $true 10 'Name'
        Start-Sleep -Milliseconds 300
        $windowedAgain = Get-PlayerSnapshot 'window-fill-exit'
        Assert-RectClose $windowedAgain.player $windowed.player '退出窗口全屏'
        Assert-Relay $relayPort '退出窗口全屏'
        Write-Output "退出窗口全屏：标题栏、全局导航与频道侧栏恢复，播放器回到窗口化位置，中继 127.0.0.1:$relayPort 未变。"
        Invoke-PlayerAction 'iptv-player-fullscreen'
        $null = Wait-Ui 'shell-titlebar' $false 15
        $null = Wait-Ui 'sidebar-primary' $false 10
        $null = Wait-Ui 'IPTV 频道侧栏' $false 10 'Name'
        Wait-PlayerWidth 0.95 10
        $nativeFullscreen = Get-PlayerSnapshot 'native-fullscreen'
        if ($nativeFullscreen.player.x -gt ($nativeFullscreen.window.x + 8) -or
            $nativeFullscreen.player.y -gt ($nativeFullscreen.window.y + 8)) { throw '原生全屏的播放器没有铺满窗口。' }
        Assert-Relay $relayPort '原生全屏'
        Save-Evidence 'native-fullscreen' $nativeFullscreen
        Write-Output "原生全屏：标题栏、全局导航与频道侧栏均隐藏，舞台宽 $($nativeFullscreen.player.w)，中继 127.0.0.1:$relayPort 未变。"
        Invoke-PlayerAction 'iptv-player-fullscreen'
        $null = Wait-Ui 'shell-titlebar' $true 15
        $null = Wait-Ui 'sidebar-primary' $true 10
        $null = Wait-Ui 'IPTV 频道侧栏' $true 10 'Name'
        Start-Sleep -Milliseconds 300
        $nativeRestored = Get-PlayerSnapshot 'native-fullscreen-exit'
        Assert-RectClose $nativeRestored.player $windowed.player '退出原生全屏'
        Assert-Relay $relayPort '退出原生全屏'
        Write-Output "退出原生全屏：标题栏、全局导航与频道侧栏恢复，中继 127.0.0.1:$relayPort 未变。"
        Invoke-PlayerChannelSwitch -ChannelKey $channelKeys['带头 HLS 频道'] `
            -SearchText '带头 HLS 频道' -Label '带头 HLS' -Gets @(
            @{ Description = '带头 HLS 入口重定向'; Match = { $_.path -eq '/media/header-hls.m3u8' -and $_.status -eq 302 } }
            @{ Description = '带头 HLS 主清单'; Match = { $_.path -eq '/media/hls/master.m3u8' -and $_.status -eq 200 } }
            @{ Description = '带头 HLS 子清单'; Match = { $_.path -eq '/media/hls/index.m3u8' -and $_.status -eq 200 } }
            @{ Description = '带头 HLS TS 分片'; Match = { $_.path -match '^/media/hls/segment-\d{3}\.ts$' -and $_.status -eq 200 } }
        )
        $relayPort = [int]$script:playerRelay
        Invoke-PlayerAction 'iptv-player-back'
        $null = Wait-Ui 'IPTV 播放页' $false 20 'Name'
        Wait-AppRelayClosed $script:process.Id $relayPort
        $search = Wait-Ui 'iptv-search' $true 20
        $null = Wait-Ui 'iptv-source-custom' $true 20
        $search.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue('带头频道')
        $null = Wait-Ui "iptv-channel-$($channelKeys['带头频道'])" $true 10
        $null = Wait-Ui "iptv-channel-$($channelKeys['集成测试频道'])" $false 5
        $search.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue('')
        $null = Wait-Ui "iptv-channel-$($channelKeys['集成测试频道'])" $true 10
        Invoke-Control 'iptv-source-custom'
        $null = Wait-Ui "iptv-channel-$($channelKeys['集成测试频道'])" $true 10
        Write-Output "返回频道列表：中继 127.0.0.1:$relayPort 已释放，搜索可筛选并清空，自定义来源可继续选择。"
        Write-Output '发布版窗口已验证媒体位置推进、上游 GET、播放器内切台/同频道保持、两档全屏和中继释放。'
    } catch {
        Save-FailureDiagnostics
        throw
    } finally {
        Stop-App
    }
}
function New-HlsVod {
    param([string] $FfmpegPath, [string] $InputPath, [string] $OutputDir)
    Remove-Item -LiteralPath $OutputDir -Recurse -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
    Push-Location $OutputDir
    try {
        & $FfmpegPath -hide_banner -loglevel error -y `
            -i $InputPath `
            -t 6 -c copy -f hls `
            -hls_time 2 -hls_list_size 0 -hls_playlist_type vod `
            -hls_segment_type mpegts `
            -hls_segment_filename 'segment-%03d.ts' `
            'index.m3u8'
        if ($LASTEXITCODE -ne 0) { throw "生成 HLS 分片失败（FFmpeg $LASTEXITCODE）。" }
    } finally {
        Pop-Location
    }
    $indexPath = Join-Path $OutputDir 'index.m3u8'
    $mediaPlaylist = Get-Content -LiteralPath $indexPath -Raw
    if ($mediaPlaylist -notmatch '(?m)^segment-\d{3}\.ts\r?$') { throw "HLS 子清单没有使用相对 TS 分片路径：$indexPath" }
    if ($mediaPlaylist -notmatch '(?m)^#EXT-X-ENDLIST\r?$') { throw "HLS 子清单不是 VOD：$indexPath" }
    if (@(Get-ChildItem -LiteralPath $OutputDir -Filter '*.ts' -File).Count -lt 1) { throw "HLS 输出没有 TS 分片：$OutputDir" }
    $masterPlaylist = "#EXTM3U`n" +
        "#EXT-X-VERSION:3`n" +
        "#EXT-X-STREAM-INF:BANDWIDTH=1000000`n" +
        "index.m3u8`n"
    [System.IO.File]::WriteAllText((Join-Path $OutputDir 'master.m3u8'), $masterPlaylist, [System.Text.UTF8Encoding]::new($false))
}
if (-not $ReleaseWindow -and -not (Get-Command $Nsh -ErrorAction SilentlyContinue)) {
    throw "找不到 nsh：$Nsh。请把 NSH 0.10.0 的 bin 加入 PATH，或用 -Nsh 指定 nsh.exe。"
}
$pythonCommand = Get-Command $Python -ErrorAction SilentlyContinue
if (-not $pythonCommand) {
    throw "找不到 Python：$Python。本机 HTTP 源使用 Python 标准库 http.server，或用 -Python 指定 python.exe。"
}
if (!$Recovery) {
    $ffmpegCommand = Get-Command $Ffmpeg -CommandType Application -ErrorAction SilentlyContinue
    if (!$ffmpegCommand) {
        throw "找不到 FFmpeg：$Ffmpeg。HLS 验收需要可直接复封装 TS 的 ffmpeg，或用 -Ffmpeg 指定 ffmpeg.exe。"
    }
}
if ($ReleaseWindow) {
    if (-not $ReleaseExe) {
        $ReleaseExe = Join-Path $windowsDir '.nsh/out/rLiveN/rLiveN.exe'
    }
    $ReleaseExe = [System.IO.Path]::GetFullPath($ReleaseExe)
    if (-not (Test-Path -LiteralPath $ReleaseExe -PathType Leaf)) {
        throw "找不到 Windows 发行版：$ReleaseExe。请下载并完整解压 GitHub Actions 便携包，或用 -ReleaseExe 指定解压后的 rLiveN.exe。"
    }
}
if (-not $MediaFile) {
    $MediaFile = Join-Path $integrationDir 'media-probe/sample.mp4'
    if (-not (Test-Path -LiteralPath $MediaFile -PathType Leaf)) {
        $prepare = Join-Path $integrationDir 'media-probe/Prepare-Sample.ps1'
        Write-Output "生成媒体样片：$prepare"
        & $prepare -Ffmpeg $Ffmpeg
        if ($LASTEXITCODE -ne 0) {
            throw "生成媒体样片失败（退出码 $LASTEXITCODE）。"
        }
    }
}
$MediaFile = [System.IO.Path]::GetFullPath($MediaFile)
if (-not (Test-Path -LiteralPath $MediaFile -PathType Leaf)) {
    throw "媒体样片仍不存在：$MediaFile"
}

New-Item -ItemType Directory -Path $mediaDir -Force | Out-Null
Copy-Item -LiteralPath $MediaFile -Destination (Join-Path $mediaDir 'sample.mp4') -Force
if (!$Recovery) { New-HlsVod -FfmpegPath $ffmpegCommand.Source -InputPath $MediaFile -OutputDir $hlsDir }
$playlist = "#EXTM3U`n" +
    "#EXTINF:-1 tvg-id=`"integration`" group-title=`"集成测试`",集成测试频道`n" +
    "http://127.0.0.1:$port/media/sample.mp4`n" +
    "#EXTINF:-1 tvg-id=`"integration-header`" group-title=`"集成测试`" " +
    "http-user-agent=`"IntegrationAgent`" http-referrer=`"http://127.0.0.1:$port/header-referer`",带头频道`n" +
    "http://127.0.0.1:$port/media/header-channel.mp4`n" +
    "#EXTINF:-1 tvg-id=`"integration-hls`" group-title=`"集成测试`" " +
    "http-user-agent=`"IntegrationAgent`" http-referrer=`"http://127.0.0.1:$port/header-referer`",带头 HLS 频道`n" +
    "http://127.0.0.1:$port/media/header-hls.m3u8`n"
if ($ReleaseWindow) {
    $playlist += "#EXTINF:-1,失效测试频道`nhttp://127.0.0.1:$port$retryPath`n"
}
[System.IO.File]::WriteAllText($playlistPath, $playlist, [System.Text.UTF8Encoding]::new($false))

Remove-Item -LiteralPath $serverOut, $serverErr -Force -ErrorAction SilentlyContinue
$arguments = "-u `"$(Join-Path $integrationDir 'serve_media.py')`" $port `"$rootDir`""
$server = Start-Process -FilePath $pythonCommand.Source -ArgumentList $arguments -PassThru `
    -RedirectStandardOutput $serverOut -RedirectStandardError $serverErr

$previousTarget = $env:CARGO_TARGET_DIR
$previousDatabase = $env:RLIVE_DB_PATH
$previousData = $env:RLIVE_DATA_DIR
$previousBypass = $env:NO_PROXY
$isolatedDatabaseDirectory = Join-Path $generatedDir ([guid]::NewGuid().ToString())
$isolatedDatabase = Join-Path $isolatedDatabaseDirectory 'rlive.db'
$testExitCode = 1
$failure = $null

try {
    $env:RLIVE_DB_PATH = $isolatedDatabase
    $env:RLIVE_DATA_DIR = $isolatedDatabaseDirectory
    $env:NO_PROXY = '127.0.0.1,localhost'
    Wait-ForServer -Process $server -LocalPort $port -StdErr $serverErr

    Write-Output "运行根：$windowsDir"
    Write-Output "本机播放列表：$playlistUrl"
    Write-Output "媒体样片：$MediaFile"

    if ($ReleaseWindow) {
        $windowHelpers = Join-Path $integrationDir 'Test-CustomSourceRelease.ps1'
        . $windowHelpers -Python $Python -WindowHelpersOnly
        Test-ReleaseWindowMedia $ReleaseExe
        $testExitCode = 0
    } else {
        if (-not $CargoTargetDir) {
            $CargoTargetDir = Join-Path $generatedDir 'cargo-target'
        }
        New-Item -ItemType Directory -Path $CargoTargetDir -Force | Out-Null
        $env:CARGO_TARGET_DIR = $CargoTargetDir
        Write-Output "CARGO_TARGET_DIR：$CargoTargetDir"

        Push-Location $windowsDir
        try {
            & $Nsh test 'integration/.live/IptvMedia.test.tsx' '--target' 'windows'
            $testExitCode = $LASTEXITCODE
        } finally {
            Pop-Location
        }
    }
} catch {
    $failure = $_
} finally {
    if ($KeepServer) {
        Write-Output "保留本机媒体服务进程 $($server.Id)。"
    } elseif (-not $server.HasExited) {
        Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
        $server.WaitForExit(5000)
    }
    $evidenceFailure = if ($null -ne $failure) {
        $failure.Exception.Message
    } elseif ($testExitCode -ne 0) {
        "验收退出码 $testExitCode"
    } else {
        $null
    }
    $evidenceStatus = if ($null -eq $evidenceFailure) { 'passed' } else { 'failed' }
    Write-Evidence $evidenceStatus $evidenceFailure
    $env:CARGO_TARGET_DIR = $previousTarget
    $env:RLIVE_DB_PATH = $previousDatabase
    $env:RLIVE_DATA_DIR = $previousData
    $env:NO_PROXY = $previousBypass
    if (!$KeepServer -and $ReleaseWindow) {
        Remove-Item -LiteralPath (Join-Path $mediaDir $retryFile) -Force -ErrorAction SilentlyContinue
    }
    Remove-Item -LiteralPath $isolatedDatabaseDirectory -Recurse -Force -ErrorAction SilentlyContinue
}

if ($null -ne $failure) {
    throw $failure
}
if ($testExitCode -ne 0) {
    throw "nsh test 失败（退出码 $testExitCode）。本机请求日志：$serverErr"
}
if ($Recovery) { return }
if (-not (Test-Path -LiteralPath $serverErr -PathType Leaf)) {
    throw "本机媒体服务没有写请求日志：$serverErr"
}

$entries = @(Get-RequestEntries)
$playlistHits = @($entries | Where-Object {
    $_.method -eq 'GET' -and $_.path -eq '/iptv-media.m3u8' -and $_.status -eq 200
}).Count
$mediaHits = @($entries | Where-Object {
    $_.path -eq '/media/sample.mp4' -and $_.status -eq 200
}).Count
$headerHits = @($entries | Where-Object {
    $_.method -eq 'GET' -and $_.path -eq '/media/protected.mp4' -and $_.status -eq 200
}).Count
$redirectHits = @($entries | Where-Object {
    $_.method -eq 'GET' -and $_.path -eq '/media/header-channel.mp4' -and $_.status -eq 302
}).Count
$headerFailures = @($entries | Where-Object {
    ($_.path -eq '/media/header-channel.mp4' -and $_.status -ne 302) -or
    ($_.path -eq '/media/protected.mp4' -and $_.status -ne 200)
}).Count
$hlsEntryPath = '/media/header-hls.m3u8'
$hlsMasterPath = '/media/hls/master.m3u8'
$hlsPlaylistPath = '/media/hls/index.m3u8'
$hlsSegmentPattern = '^/media/hls/segment-\d{3}\.ts$'
$hlsRedirectHits = @($entries | Where-Object {
    $_.method -eq 'GET' -and $_.path -eq $hlsEntryPath -and $_.status -eq 302
}).Count
$hlsMasterHits = @($entries | Where-Object {
    $_.method -eq 'GET' -and $_.path -eq $hlsMasterPath -and $_.status -eq 200
}).Count
$hlsPlaylistHits = @($entries | Where-Object {
    $_.method -eq 'GET' -and $_.path -eq $hlsPlaylistPath -and $_.status -eq 200
}).Count
$hlsSegmentHits = @($entries | Where-Object {
    $_.method -eq 'GET' -and $_.path -match $hlsSegmentPattern -and $_.status -eq 200
}).Count
$hlsRequests = @($entries | Where-Object {
    $_.path -eq $hlsEntryPath -or
    $_.path -eq $hlsMasterPath -or
    $_.path -eq $hlsPlaylistPath -or
    $_.path -match $hlsSegmentPattern
})
$hlsHeaderFailures = @($hlsRequests | Where-Object { $_.status -eq 403 }).Count
$hlsStatusFailures = @($hlsRequests | Where-Object {
    ($_.path -eq $hlsEntryPath -and $_.status -ne 302) -or
    ($_.path -ne $hlsEntryPath -and $_.status -ne 200)
}).Count

if ($playlistHits -lt 1) {
    throw "本机请求日志中没有成功的 M3U 请求：$serverErr"
}
if ($mediaHits -lt 1) {
    throw "本机请求日志中没有成功的媒体请求：$serverErr"
}
if ($redirectHits -lt 1 -or $headerHits -lt 1 -or $headerFailures -ne 0) {
    throw "带头频道未完成重定向、媒体未被成功读取或请求头不完整：$serverErr"
}
if ($hlsRedirectHits -lt 1 -or $hlsMasterHits -lt 1 -or $hlsPlaylistHits -lt 1 -or
    $hlsSegmentHits -lt 1 -or $hlsHeaderFailures -ne 0 -or $hlsStatusFailures -ne 0) {
    throw "带头 HLS 未完成入口重定向、清单/TS 未被成功读取或请求头不完整：$serverErr"
}

Write-Output (
    "请求日志通过：M3U=$playlistHits，媒体=$mediaHits，带头 MP4 重定向=$redirectHits，" +
    "带头 MP4 媒体=$headerHits，HLS 入口=$hlsRedirectHits，HLS 主清单=$hlsMasterHits，" +
    "HLS 子清单=$hlsPlaylistHits，HLS TS=$hlsSegmentHits，缺失请求头=0"
)
if ($ReleaseWindow) {
    Write-Output '发布版窗口媒体验收通过；已确认媒体位置推进、媒体 GET 与中继生命周期，未检查声音和画面。'
} else {
    Write-Output "集成测试通过。"
}
