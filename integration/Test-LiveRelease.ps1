#Requires -Version 7.0
[CmdletBinding()]
param(
    [ValidateSet('acfun', 'bilibili', 'douyin', 'twitch', 'youtube', 'douyu', 'huya')][string] $Site = 'twitch',
    [string] $SearchKeyword,
    [string] $RoomId,
    [string] $CategoryParent,
    [string] $CategoryName,
    [switch] $DiscoverCategory,
    [switch] $CheckLoadMore,
    [switch] $OpenCategoryRoom,
    [switch] $RecoverFromCategoryError,
    [string] $Python = 'python',
    [ValidateRange(10, 120)][int] $TimeoutSeconds = 45,
    [switch] $SwitchQuality,
    [ValidateSet('mid', 'low')][string] $QualityPreference,
    [switch] $SwitchSource,
    [switch] $ExpectOffline,
    [switch] $WakeDisplay,
    [switch] $AnchorFollows,
    [switch] $CheckRoomLinkButton,
    [switch] $ExpectRemux,
    [long] $ObserveSeconds = 0,
    [switch] $CompareDisplayWake,
    [switch] $ObserveVideoFrames,
    [string] $EvidenceDir
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
. (Join-Path $PSScriptRoot 'LiveObservation.ps1')
$searchMode = $PSBoundParameters.ContainsKey('SearchKeyword')
if ($searchMode) {
    if ([string]::IsNullOrWhiteSpace($SearchKeyword)) { throw '-SearchKeyword 不能为空' }
    $searchConflicts = @(
        if ($PSBoundParameters.ContainsKey('RoomId')) { '-RoomId' }
        if ($PSBoundParameters.ContainsKey('CategoryParent')) { '-CategoryParent' }
        if ($PSBoundParameters.ContainsKey('CategoryName')) { '-CategoryName' }
        if ($DiscoverCategory) { '-DiscoverCategory' }
        if ($CheckLoadMore) { '-CheckLoadMore' }
        if ($OpenCategoryRoom) { '-OpenCategoryRoom' }
        if ($SwitchQuality) { '-SwitchQuality' }
        if ($SwitchSource) { '-SwitchSource' }
        if ($ExpectOffline) { '-ExpectOffline' }
        if ($WakeDisplay) { '-WakeDisplay' }
        if ($AnchorFollows) { '-AnchorFollows' }
        if ($ExpectRemux) { '-ExpectRemux' }
        if ($PSBoundParameters.ContainsKey('ObserveSeconds')) { '-ObserveSeconds' }
        if ($CompareDisplayWake) { '-CompareDisplayWake' }
        if ($ObserveVideoFrames) { '-ObserveVideoFrames' }
        if ($PSBoundParameters.ContainsKey('EvidenceDir')) { '-EvidenceDir' }
    )
    if ($searchConflicts.Count -gt 0) {
        throw "-SearchKeyword 不能与以下参数组合：$($searchConflicts -join '、')"
    }
}
if ($ExpectOffline -and (!$RoomId -or $SwitchQuality -or $SwitchSource)) { throw '离线验收需指定 -RoomId，不能切换画质或线路' }
if ($QualityPreference -and ($ExpectOffline -or $searchMode -or $DiscoverCategory -or $CategoryName)) { throw '起始画质验收需进入在播房间，不能与分类、搜索或离线验收组合' }
if ($CheckRoomLinkButton -and ($searchMode -or $DiscoverCategory -or $CategoryName)) { throw '复制房间链接验收需直接进入房间' }
if ($RecoverFromCategoryError -and !$OpenCategoryRoom) { throw '-RecoverFromCategoryError 需要 -OpenCategoryRoom' }
if ($DiscoverCategory -and $CategoryName) { throw '-DiscoverCategory 与 -CategoryName 不能同时使用' }
if (($CategoryParent -or $CheckLoadMore -or $OpenCategoryRoom) -and !($CategoryName -or $DiscoverCategory)) { throw '分类验收需指定 -DiscoverCategory 或 -CategoryName' }
if (($CategoryName -or $DiscoverCategory) -and ($RoomId -or $SwitchQuality -or $SwitchSource -or $ExpectOffline)) { throw '分类验收不使用房间播放参数' }
if ($AnchorFollows -and ($CategoryName -or $DiscoverCategory)) { throw '主播关注验收需要进入房间，不能与分类验收同时运行' }
if ($ObserveSeconds -lt 0) { throw '-ObserveSeconds 必须为 0 或正数' }
$observe = $ObserveSeconds -gt 0
if ($ObserveVideoFrames -and !$observe) { throw '-ObserveVideoFrames 需要指定 -ObserveSeconds' }
if ($CompareDisplayWake -and (!$WakeDisplay -or $ObserveSeconds -lt 20)) {
    throw '-CompareDisplayWake 需要 -WakeDisplay 和至少 20 秒的窗口观测'
}
$observationFailure = $null
if ($observe -and [string]::IsNullOrWhiteSpace($EvidenceDir)) { throw '启用 -ObserveSeconds 时必须指定 -EvidenceDir' }
if ($observe -and $ExpectOffline) { throw '离线验收不能启用长播观测' }
if ($observe -and ($CategoryName -or $DiscoverCategory)) { throw '分类验收不能启用长播观测' }
if ($observe) {
    $evidencePath = [IO.Path]::GetFullPath($EvidenceDir)
    if (Test-Path -LiteralPath $evidencePath) { throw "证据路径已存在，拒绝覆盖：$evidencePath" }
}
if ($WakeDisplay -and !('LiveReleaseDisplayNative' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class LiveReleaseDisplayNative
{
    public const uint ES_CONTINUOUS = 0x80000000;
    public const uint ES_SYSTEM_REQUIRED = 0x00000001;
    public const uint ES_DISPLAY_REQUIRED = 0x00000002;

    public const uint WM_SYSCOMMAND = 0x0112;
    public const uint SC_MONITORPOWER = 0xF170;
    public const uint SMTO_ABORTIFHUNG = 0x0002;

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern uint SetThreadExecutionState(uint esFlags);

    [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr SendMessageTimeout(
        IntPtr hWnd,
        uint msg,
        UIntPtr wParam,
        IntPtr lParam,
        uint flags,
        uint timeout,
        out UIntPtr result);
}
'@
}

function Resolve-DouyinPublicRoomId([string] $Value) {
    $text = $Value.Trim()
    if ($text -match '^\d{1,16}$') { return $text }
    $match = [regex]::Match(
        $text,
        '^(?:https?:)?(?://)?(?:www\.)?live\.douyin\.com/(\d{1,16})/?(?:[?#].*)?$',
        [Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if ($match.Success) { return $match.Groups[1].Value }
    throw '抖音验收请使用公开短房号（1-16 位数字）或 live.douyin.com 房间链接'
}

function Resolve-DouyinRecommendationWebRoomId([string] $InternalRoomId) {
    $resolve = @'
import json
import sys
import urllib.parse
import urllib.request

def fail():
    raise SystemExit(1)

try:
    query = urllib.parse.urlencode({
        "type_id": "0",
        "live_id": "1",
        "room_id": sys.argv[1],
        "sec_user_id": "",
        "version_code": "99.99.99",
        "app_id": "6383",
    })
    request = urllib.request.Request(
        "https://webcast.amemv.com/webcast/room/reflow/info/?" + query,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
            "Referer": "https://live.douyin.com/",
            "Accept": "application/json, text/plain, */*",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
        },
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        root = json.loads(response.read().decode("utf-8-sig"))
    if int(root.get("status_code") or 0) != 0:
        fail()
    room = (root.get("data") or {}).get("room") or {}
    owner = room.get("owner") or {}
    if str(room.get("id_str") or "") != sys.argv[1]:
        fail()
    web_room_id = str(owner.get("web_rid") or "")
    if not web_room_id.isascii() or not web_room_id.isdigit() or not 1 <= len(web_room_id) <= 16 or web_room_id == "0":
        fail()
    print(web_room_id)
except SystemExit:
    raise
except BaseException:
    raise SystemExit(1)
'@
    $resolved = & $Python -c $resolve $InternalRoomId 2>$null
    if ($LASTEXITCODE -or !$resolved) { return $null }
    $webRoomId = ([string]($resolved | Select-Object -First 1)).Trim()
    if ($webRoomId -notmatch '^\d{1,16}$' -or $webRoomId -eq '0') { return $null }
    return $webRoomId
}

$douyinRoomInput = $null
$douyinRoomIsLink = $false
if ($Site -eq 'douyin' -and $RoomId) {
    $douyinRoomInput = $RoomId.Trim()
    $douyinRoomIsLink = $douyinRoomInput -notmatch '^\d{1,16}$'
    $RoomId = Resolve-DouyinPublicRoomId $douyinRoomInput
}

$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$exe = Join-Path $repo '.nsh\out\rLiveN\rLiveN.exe'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw "找不到 Windows 发行版：$exe。请将 GitHub Actions 便携包完整解压到 .nsh/out。" }
$directory = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('rlive-live-' + [guid]::NewGuid()))
$db = Join-Path $directory.FullName 'rlive.db'
$previousDb = $env:RLIVE_DB_PATH
$env:RLIVE_DB_PATH = $db
$siteLabel = @{ acfun = 'AcFun'; bilibili = 'B站'; douyin = '抖音'; twitch = 'Twitch'; youtube = 'YouTube'; douyu = '斗鱼'; huya = '虎牙' }[$Site]
$liveSiteIds = @('acfun', 'bilibili', 'douyin', 'douyu', 'huya', 'twitch', 'youtube')
$siblingSite = if ($Site -eq 'bilibili') { 'douyin' } else { 'bilibili' }
$checkRemux = $ExpectRemux -or $Site -in @('douyu', 'huya')
$app = $null
$previousExecutionState = [uint32]0
$displayKeepAwake = $false

function Get-Controls {
    $app.Refresh()
    if ($app.HasExited) { throw "应用已退出：$($app.ExitCode)" }
    if ($app.MainWindowHandle -ne 0) {
        try {
            $root = [Windows.Automation.AutomationElement]::FromHandle($app.MainWindowHandle)
            $root.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
        } catch [Windows.Automation.ElementNotAvailableException], [System.Runtime.InteropServices.COMException] {}
    }
}

function Get-OtherLiveSite {
    return @($liveSiteIds | Where-Object { $_ -cne $Site })[0]
}

function Wait-Control([scriptblock] $Match, [string] $Description) {
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        foreach ($control in Get-Controls) {
            try {
                $item = $control.Current
                if ($item.IsEnabled -and (& $Match $item $control)) { return $control }
            } catch [Windows.Automation.ElementNotAvailableException], [System.Runtime.InteropServices.COMException] {}
        }
        Start-Sleep -Milliseconds 180
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "等待 $Description 超时。$(Get-LiveStatus)"
}

function Find-Id([string] $Id) { Wait-Control { $args[0].AutomationId -eq $Id } $Id }

function Test-PlaybackSettingsOpen {
    $labels = @("选择 $siteLabel 直播画质", "选择 $siteLabel 直播线路")
    foreach ($control in Get-Controls) {
        try {
            $item = $control.Current
            if ($item.ControlType -eq [Windows.Automation.ControlType]::ComboBox -and
                $item.Name -in $labels -and !$item.IsOffscreen) { return $true }
        } catch [Windows.Automation.ElementNotAvailableException], [System.Runtime.InteropServices.COMException] {}
    }
    return $false
}

function Open-PlaybackCombo([string] $Setting) {
    if (!(Test-PlaybackSettingsOpen)) {
        (Find-Id 'live-player-stage').SetFocus()
        Invoke-Id 'live-playback-settings'
    }
    $label = "选择 $siteLabel 直播$Setting"
    Wait-Control {
        $args[0].Name -ceq $label -and !$args[0].IsOffscreen -and
            $args[0].ControlType -eq [Windows.Automation.ControlType]::ComboBox
    } "${Setting}下拉框"
}

function Close-PlaybackSettings {
    if (!(Test-PlaybackSettingsOpen)) { return }
    Invoke-Id 'live-playback-settings'
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        if (!(Test-PlaybackSettingsOpen)) { return }
        Start-Sleep -Milliseconds 120
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "播放设置没有收起。$(Get-LiveStatus)"
}

function Confirm-ComboChoice($ComboBox, [string] $Choice, [string] $Description) {
    $expand = $ComboBox.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
    try {
        $expand.Expand()
        $null = Wait-Control {
            $args[0].ControlType -eq [Windows.Automation.ControlType]::ListItem -and
                !$args[0].IsOffscreen -and
                $args[0].Name -ceq $Choice -and
                $ComboBox.Current.HelpText -ceq $Choice -and
                $args[1].GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected
        } $Description
    } finally {
        $expand.Collapse()
    }
}

function Confirm-PlaybackChoice([string] $Setting, [string] $Choice) {
    try {
        $combo = Open-PlaybackCombo $Setting
        Confirm-ComboChoice $combo $Choice "${Setting}选项 $Choice 已选中"
    } finally {
        Close-PlaybackSettings
    }
}

function Invoke-Id([string] $Id) {
    if ($Id -eq 'live-back') { (Find-Id 'live-player-stage').SetFocus() }
    (Find-Id $Id).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
}

function Confirm-InitialQuality {
    try {
        $combo = Open-PlaybackCombo '画质'
        $expand = $combo.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern)
        try {
            $expand.Expand()
            $null = Wait-Control { $args[0].ControlType -eq [Windows.Automation.ControlType]::ListItem -and !$args[0].IsOffscreen } '画质选项'
            $items = @(Get-Controls | Where-Object { $_.Current.ControlType -eq [Windows.Automation.ControlType]::ListItem })
            if ($items.Count -lt 2) { throw '起始画质验收需要至少两档画质' }
            $index = if ($QualityPreference -eq 'low') { $items.Count - 1 } else { [int][Math]::Floor($items.Count / 2) }
            $choice = $items[$index].Current.Name
            if (!$choice -or $combo.Current.HelpText -cne $choice -or !$items[$index].GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected) {
                throw "起始画质不符：$QualityPreference 预期 $choice，实际 $($combo.Current.HelpText)"
            }
            Write-Output "${siteLabel}：按 $QualityPreference 偏好从 $($items.Count) 档画质中选中 $choice。"
        } finally {
            $expand.Collapse()
        }
    } finally {
        Close-PlaybackSettings
    }
}

function Select-Tab([string] $Id) {
    $tab = Find-Id $Id
    $selection = $null
    if ($tab.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selection)) {
        $selection.Select()
    } else {
        $tab.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
}

function Wait-AnchorToggle([bool] $Saved) {
    $prefix = if ($Saved) { '取消关注 ' } else { '关注 ' }
    Wait-Control { $args[0].AutomationId -eq 'live-room-follow-toggle' -and $args[0].Name.StartsWith($prefix, [StringComparison]::Ordinal) } "房间按钮显示 $prefix"
}

function Stop-App {
    if ($app -and !$app.HasExited) {
        $null = $app.CloseMainWindow()
        if (!$app.WaitForExit(5000)) { $app.Kill(); $app.WaitForExit() }
    }
}

function Get-Input {
    (Find-Id 'live-search-input').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
}

function Select-LiveCategory {
    $entry = Wait-Control { $args[0].AutomationId -like 'live-category-chip-*' } '直播分类横栏'
    $catalogButton = Get-Controls | Where-Object { $_.Current.AutomationId -eq 'live-category-open' } | Select-Object -First 1
    if (!$catalogButton) {
        if ($CategoryName) {
            $entry = Wait-Control { $args[0].AutomationId -like 'live-category-chip-*' -and $args[0].Name -eq $CategoryName } $CategoryName
        }
        $name = $entry.Current.Name
        Select-Tab $entry.Current.AutomationId
        return $name
    }

    Invoke-Id 'live-category-open'
    $catalog = Find-Id 'live-category-catalog-list'
    $pattern = $null
    $null = $catalog.TryGetCurrentPattern([Windows.Automation.ScrollPattern]::Pattern, [ref]$pattern)
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    do {
        $container = $catalog
        if ($CategoryParent) {
            $container = Get-Controls | Where-Object {
                $_.Current.AutomationId -like 'live-catalog-group-*' -and $_.Current.Name -eq $CategoryParent
            } | Select-Object -First 1
        }
        if ($container) {
            $options = $container.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition)
            foreach ($option in $options) {
                $item = $option.Current
                if ($item.AutomationId -notlike 'live-catalog-option-*') { continue }
                if ($CategoryName -and $item.Name -ne $CategoryName) { continue }
                if (!$CategoryName -and $item.AutomationId -like '*-0') { continue }
                $option.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
                return $item.Name
            }
        }
        if (!$pattern -or !$pattern.Current.VerticallyScrollable -or $pattern.Current.VerticalScrollPercent -ge 100) { break }
        $pattern.Scroll([Windows.Automation.ScrollAmount]::NoAmount, [Windows.Automation.ScrollAmount]::LargeIncrement)
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "未在分类目录中找到所需分类：$CategoryParent $CategoryName"
}

function Wait-BrowseResults([string] $Title, [int] $Page = 0) {
    $label = if ($Page -gt 0) { "$Title，第 $Page 页" } else { $Title }
    $null = Wait-Control { $args[0].AutomationId -eq 'live-room-list' -and $args[0].Name -eq $label } $label
    $card = Wait-Control { $args[0].AutomationId -like "live-room-card-$Site-*" } "$label 的房间"
    Write-Output "${siteLabel}：$label，首张可访问房间卡片 $($card.Current.AutomationId)。"
}

function Confirm-FeedAppend {
    $list = Find-Id 'live-room-list'
    $pattern = $list.GetCurrentPattern([Windows.Automation.ScrollPattern]::Pattern)
    $before = $pattern.Current.VerticalViewSize
    $pattern.SetScrollPercent([Windows.Automation.ScrollPattern]::NoScroll, 100)
    $null = Wait-Control { $args[0].AutomationId -eq 'live-room-list' -and $pattern.Current.VerticalViewSize -lt $before } '滚动到底后追加房间'
    Write-Output "${siteLabel}：滚动到底后自动追加房间。"
}

function Get-LiveStatus {
    $status = Get-Controls | ForEach-Object {
        try { $_.Current.Name } catch [Windows.Automation.ElementNotAvailableException], [System.Runtime.InteropServices.COMException] {}
    } |
        Where-Object { $_ -match '播放状态：|失败|未开播|没有公开直播|无可用流|无法加载|暂无|未找到该 Twitch 频道|频道资料不完整|无法确认该 YouTube 视频的直播状态|YouTube 要求' } | Select-Object -Unique
    return $status -join ' '
}

function Wait-Room([switch] $Reopened) {
    (Find-Id 'live-player-stage').SetFocus()
    $terminal = @('播放状态：未开播', '播放状态：请求失败', '播放状态：播放失败', '播放状态：无可用流')
    $room = Wait-Control {
        $args[0].AutomationId -eq 'live-native-video' -or
            ($args[0].AutomationId -eq 'live-playback-status' -and $args[0].Name -in $terminal)
    } '原生播放器或房间状态'
    if ($room.Current.AutomationId -eq 'live-native-video') {
        if ($ExpectOffline -and !$Reopened) { throw "预期房间未开播，但已打开播放器。$(Get-LiveStatus)" }
        if (!$ExpectOffline) { Request-DisplayOn }
        $advance = Wait-MediaAdvance
        if ($Site -eq 'douyin') {
            Write-Host "${siteLabel}：真实媒体位置从 $($advance.First) 秒推进到 $($advance.Current) 秒。"
        }
        return
    }
    $actual = $room.Current.Name
    if ($ExpectOffline -and $actual -eq '播放状态：未开播') { return }
    if ($Reopened -and $ExpectOffline -and $actual -eq '播放状态：请求失败' -and $Site -eq 'youtube' -and
        (Get-LiveStatus) -match '该 YouTube 频道当前没有公开直播') { return }
    throw "房间未达到预期状态。$(Get-LiveStatus)"
}

function Wait-Relay([bool] $Open, [int] $PreviousPort = 0) {
    $waitSeconds = if ($Open -and $PreviousPort) { $TimeoutSeconds } else { 12 }
    $deadline = [DateTime]::UtcNow.AddSeconds($waitSeconds)
    do {
        $ports = @(Get-NetTCPConnection -State Listen -LocalAddress 127.0.0.1 -OwningProcess $app.Id -ErrorAction SilentlyContinue)
        if (!$Open -and $ports.Count -eq 0) { return }
        if ($Open -and $ports.Count -eq 1 -and $ports[0].LocalPort -ne $PreviousPort) { return $ports[0].LocalPort }
        Start-Sleep -Milliseconds 180
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "中继监听没有达到预期状态：open=$Open，previousPort=$PreviousPort。$(Get-LiveStatus)"
}

function Wait-Remux([bool] $Open) {
    $name = if ($env:RLIVE_FFMPEG_PATH) { Split-Path $env:RLIVE_FFMPEG_PATH -Leaf } else { 'ffmpeg.exe' }
    $deadline = [DateTime]::UtcNow.AddSeconds(12)
    do {
        $processes = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($app.Id)" |
            Where-Object Name -eq $name)
        if ($processes.Count -eq [int]$Open) { return }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "FFmpeg 子进程没有达到预期状态：open=$Open"
}

function Wait-MediaAdvance {
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    $first = $null
    $previous = $null
    do {
        $sample = Get-LiveObservationSample -App $app
        if ($sample.state -eq 'app_exited') { throw "应用已退出：$($app.ExitCode)" }
        if ($sample.state -eq 'player_error') { throw "播放器报错。$(Get-LiveStatus)" }
        if ($null -ne $sample.media_seconds) {
            $current = [int]$sample.media_seconds
            if ($null -eq $first -or ($null -ne $previous -and $current -lt $previous)) {
                $first = $current
            } elseif ($current - $first -ge 1) {
                return [pscustomobject]@{ First = $first; Current = $current }
            }
            $previous = $current
        }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "等待真实媒体位置推进超时。$(Get-LiveStatus)"
}

function Confirm-Playback([int] $PreviousPort = 0) {
    $port = Wait-Relay $true $PreviousPort
    if ($checkRemux) { Wait-Remux $true }
    return $port
}

function Request-DisplayOn {
    if (!$WakeDisplay) { return }
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    $handle = [IntPtr]::Zero
    do {
        $app.Refresh()
        if ($app.HasExited) { throw "应用已退出：$($app.ExitCode)" }
        $handle = [IntPtr]$app.MainWindowHandle
        if ($handle -ne [IntPtr]::Zero) { break }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($handle -eq [IntPtr]::Zero) { throw '应用主窗口未就绪，无法请求唤醒显示器' }

    $result = [UIntPtr]::Zero
    $sent = [LiveReleaseDisplayNative]::SendMessageTimeout(
        $handle,
        [LiveReleaseDisplayNative]::WM_SYSCOMMAND,
        [UIntPtr][LiveReleaseDisplayNative]::SC_MONITORPOWER,
        [IntPtr](-1),
        [LiveReleaseDisplayNative]::SMTO_ABORTIFHUNG,
        2000,
        [ref]$result)
    if ($sent -eq [IntPtr]::Zero) { throw '请求唤醒显示器失败：SendMessageTimeoutW 未返回成功' }
}

try {
    if ($WakeDisplay) {
        $flags = [uint32](
            [LiveReleaseDisplayNative]::ES_CONTINUOUS -bor
            [LiveReleaseDisplayNative]::ES_SYSTEM_REQUIRED -bor
            [LiveReleaseDisplayNative]::ES_DISPLAY_REQUIRED)
        $previousExecutionState = [uint32][LiveReleaseDisplayNative]::SetThreadExecutionState($flags)
        if (!$previousExecutionState) { throw 'Windows 未接受保持亮屏请求' }
        $displayKeepAwake = $true
    }
    $app = Start-Process $exe -WorkingDirectory (Split-Path $exe) -PassThru
    Invoke-Id 'create-local-database'
    $null = Wait-Control { $args[0].Name -eq '暂无观看记录' } '新库初始化完成'
    if ($QualityPreference) {
        Invoke-Id 'nav-settings'
        Invoke-Id 'settings-open-playback'
        Invoke-Id "settings-quality-$QualityPreference"
        $checkPreference = @'
import json, sqlite3, sys, time
with sqlite3.connect(sys.argv[1]) as db:
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        row = db.execute("SELECT value FROM settings_kv WHERE key='app_settings'").fetchone()
        if row and json.loads(row[0]).get('quality_level') == sys.argv[2]: break
        time.sleep(0.1)
    else: sys.exit('quality_level was not persisted')
'@
        & $Python -c $checkPreference $db $QualityPreference
        if ($LASTEXITCODE) { throw '隔离库没有保存所选起始画质' }
        Stop-App
        $app = Start-Process $exe -WorkingDirectory (Split-Path $exe) -PassThru
    }
    Invoke-Id 'nav-live'
    Select-Tab "live-site-$Site"
    if ($searchMode) {
        Invoke-Id 'live-search-open'
        $searchTitle = '搜索“{0}”' -f $SearchKeyword
        (Get-Input).SetValue($SearchKeyword)
        Invoke-Id 'live-search-submit'
        Wait-BrowseResults $searchTitle 1
        Wait-Relay $false
        Write-Output ('{0}：搜索“{1}”返回第 1 页房间卡片，没有开启中继。' -f $siteLabel, $SearchKeyword)

        $otherSite = Get-OtherLiveSite
        Select-Tab "live-site-$otherSite"
        $null = Wait-Control {
            $args[0].AutomationId -eq "live-site-$otherSite" -and
                $args[1].GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected
        } '切换到另一平台'
        if ((Get-Input).Current.Value -ne $SearchKeyword) { throw '切换到另一平台后未保留搜索关键词' }
        Select-Tab "live-site-$Site"
        Wait-BrowseResults $searchTitle 1
        if ((Get-Input).Current.Value -ne $SearchKeyword) { throw '切站返回后未保留搜索关键词' }
        Wait-Relay $false
        Write-Output "${siteLabel}：切到另一平台再返回，保留搜索关键词、第 1 页结果模式和站点房间卡片，仍没有中继。"
        return
    }
    if ($DiscoverCategory -or $CategoryName) {
        $categoryLabel = Select-LiveCategory
        Wait-BrowseResults $categoryLabel
        if ($CheckLoadMore) { Confirm-FeedAppend }
        $otherSite = Get-OtherLiveSite
        Select-Tab "live-site-$otherSite"
        Select-Tab "live-site-$Site"
        Wait-BrowseResults $categoryLabel
        if ($OpenCategoryRoom) {
            $card = Wait-Control { $args[0].AutomationId -like "live-room-card-$Site-*" } '当前分类房间卡片'
            $cardId = $card.Current.AutomationId
            if ($RecoverFromCategoryError) {
                $prefix = "live-room-card-$Site-"
                $failedRoom = $cardId.Substring($prefix.Length)
                $proxyBackup = Join-Path $directory.FullName 'app-settings-proxy-backup.json'
                $proxySocket = $null
                $settingsSaved = $false
                $otherId = $null
                try {
                    $saveSettings = @'
import json, sqlite3, sys
db_path, backup_path = sys.argv[1:3]
with sqlite3.connect(db_path, timeout=5) as db:
    row = db.execute("SELECT value FROM settings_kv WHERE key='app_settings'").fetchone()
state = {"present": row is not None}
if row is not None:
    state["raw"] = row[0]
with open(backup_path, "w", encoding="utf-8") as handle:
    json.dump(state, handle, ensure_ascii=False)
'@
                    & $Python -c $saveSettings $db $proxyBackup
                    if ($LASTEXITCODE) { throw '保存 app_settings 原始状态失败' }
                    $settingsSaved = $true

                    $hasSettings = @'
import sqlite3, sys
with sqlite3.connect(sys.argv[1], timeout=5) as db:
    print(1 if db.execute("SELECT 1 FROM settings_kv WHERE key='app_settings'").fetchone() else 0)
'@
                    $present = (& $Python -c $hasSettings $db | Out-String).Trim()
                    if ($LASTEXITCODE) { throw '读取 app_settings 是否存在失败' }
                    if ($present -ne '1') {
                        Invoke-Id 'appearance-toggle'
                        $deadline = [DateTime]::UtcNow.AddSeconds(10)
                        do {
                            Start-Sleep -Milliseconds 100
                            $present = (& $Python -c $hasSettings $db | Out-String).Trim()
                            if ($LASTEXITCODE) { throw '等待 app_settings 创建失败' }
                        } while ($present -ne '1' -and [DateTime]::UtcNow -lt $deadline)
                        if ($present -ne '1') { throw '未能在隔离库中创建 app_settings 记录' }
                    }

                    $proxySocket = [System.Net.Sockets.Socket]::new(
                        [System.Net.Sockets.AddressFamily]::InterNetwork,
                        [System.Net.Sockets.SocketType]::Stream,
                        [System.Net.Sockets.ProtocolType]::Tcp)
                    $proxySocket.Bind([System.Net.IPEndPoint]::new([System.Net.IPAddress]::Loopback, 0))
                    $proxyPort = ([System.Net.IPEndPoint]$proxySocket.LocalEndPoint).Port
                    if (!$proxySocket.IsBound -or $proxyPort -le 0) { throw '临时 TCP 端口绑定失败' }
                    $deadProxy = "http://127.0.0.1:$proxyPort"

                    $setProxy = @'
import json, sqlite3, sys
db_path, proxy = sys.argv[1:3]
with sqlite3.connect(db_path, timeout=5) as db:
    row = db.execute("SELECT value FROM settings_kv WHERE key='app_settings'").fetchone()
    if row is None:
        sys.exit('app_settings missing')
    value = json.loads(row[0])
    value["proxy_mode"] = "custom"
    value["proxy"] = proxy
    db.execute(
        "UPDATE settings_kv SET value=? WHERE key='app_settings'",
        (json.dumps(value, ensure_ascii=False, separators=(',', ':')),),
    )
    row = db.execute("SELECT value FROM settings_kv WHERE key='app_settings'").fetchone()
    saved = json.loads(row[0])
    if saved.get("proxy_mode") != "custom" or saved.get("proxy") != proxy:
        sys.exit('temporary proxy was not saved')
'@
                    & $Python -c $setProxy $db $deadProxy
                    if ($LASTEXITCODE) { throw '写入临时 custom HTTP proxy 失败' }
                    Write-Output "${siteLabel}：隔离库已临时使用 $deadProxy，打开首张卡片 $cardId 验证失败。"

                    Write-Output "${siteLabel}：从分类 $categoryLabel 打开 $cardId。"
                    $card.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
                    $null = Wait-Control { $args[0].AutomationId -eq 'live-playback-status' -and $args[0].Name -eq '播放状态：请求失败' } '首个房间报告请求失败'
                    $null = Wait-Control { $args[0].Name -ceq $failedRoom } '失败房间的房号'
                    Wait-Relay $false
                    if ($checkRemux) { Wait-Remux $false }
                    Write-Output "${siteLabel}：$failedRoom 没有中继监听。$(Get-LiveStatus)"
                    Invoke-Id 'live-back'
                    Wait-BrowseResults $categoryLabel
                    $null = Find-Id $cardId
                    $other = Wait-Control {
                        $args[0].AutomationId -like "$prefix*" -and $args[0].AutomationId -cne $cardId
                    } '原分类页的另一个房间'
                    $otherId = $other.Current.AutomationId
                    Write-Output "${siteLabel}：失败后返回原分类，原卡片仍在，准备恢复代理后打开 $otherId。"
                } finally {
                    try {
                        if ($settingsSaved) {
                            $restoreSettings = @'
import json, sqlite3, sys
db_path, backup_path = sys.argv[1:3]
with open(backup_path, "r", encoding="utf-8") as handle:
    state = json.load(handle)
with sqlite3.connect(db_path, timeout=5) as db:
    if state["present"]:
        db.execute(
            "INSERT INTO settings_kv(key,value) VALUES('app_settings',?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            (state["raw"],),
        )
    else:
        db.execute("DELETE FROM settings_kv WHERE key='app_settings'")
    row = db.execute("SELECT value FROM settings_kv WHERE key='app_settings'").fetchone()
    if state["present"]:
        if row is None or row[0] != state["raw"]:
            sys.exit('app_settings raw value was not restored')
    elif row is not None:
        sys.exit('app_settings record should be absent')
'@
                            & $Python -c $restoreSettings $db $proxyBackup
                            if ($LASTEXITCODE) { throw '恢复 app_settings 原始状态失败' }
                        }
                    } finally {
                        if ($proxySocket) {
                            $proxySocket.Dispose()
                            $proxySocket = $null
                        }
                    }
                    if ($settingsSaved) {
                        Write-Output "${siteLabel}：已恢复 app_settings 并释放临时代理端口。"
                    }
                }
                if (!$otherId) { throw '没有找到可用的第二张房间卡片' }
                $cardId = $otherId
                Write-Output "${siteLabel}：代理恢复后打开另一张卡片 $cardId。"
                (Find-Id $cardId).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
            } else {
                Write-Output "${siteLabel}：从分类 $categoryLabel 打开 $cardId。"
                $card.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
            }
            Wait-Room
            $null = Confirm-Playback
            Invoke-Id 'live-back'
            Wait-BrowseResults $categoryLabel
            $null = Find-Id $cardId
            Wait-Relay $false
            if ($checkRemux) { Wait-Remux $false }
            Write-Output "${siteLabel}：媒体时钟推进，离房后释放中继并返回原分类页，房间卡片 $cardId 仍在。"
        }
        Select-Tab 'live-category-recommend'
        Wait-BrowseResults '推荐直播'
        Wait-Relay $false
        return
    }
    $fromRecommendation = !$RoomId
    $douyinOpenRecommendation = $Site -eq 'douyin' -and $fromRecommendation
    if ($fromRecommendation) {
        $prefix = "live-room-card-$Site-"
        $card = Wait-Control { $args[0].AutomationId -like "$prefix*" } "$siteLabel 公开推荐结果"
        $cardRoomId = $card.Current.AutomationId.Substring($prefix.Length)
        if ($Site -eq 'douyin') {
            if ($cardRoomId -match '^[0-9]{1,16}$') {
                $RoomId = $cardRoomId
                Write-Output "抖音：推荐页首张卡片为公开短房号 $RoomId。"
            } elseif ($cardRoomId -match '^[0-9]{17,}$') {
                $RoomId = Resolve-DouyinRecommendationWebRoomId $cardRoomId
                if (!$RoomId) { throw '抖音推荐卡片匿名核对失败' }
                Write-Output "抖音：推荐页首张卡片已匿名核对为公开短房号 $RoomId。"
            } else {
                throw '抖音推荐卡片房号格式异常'
            }
        } else {
            $RoomId = $cardRoomId
            Write-Output "${siteLabel}：收到公开推荐结果 $RoomId。"
        }
        if ($Site -eq 'twitch') {
            Invoke-Id 'live-search-open'
            (Get-Input).SetValue($RoomId)
            Invoke-Id 'live-search-submit'
            $label = '搜索“{0}”，第 1 页' -f $RoomId
            $null = Wait-Control { $args[0].Name -eq $label } 'Twitch 搜索结果'
            $null = Find-Id "$prefix$RoomId"
            Write-Output 'Twitch：按频道名搜索返回了同一个直播间。'
        }
    }
    if ($Site -eq 'douyin' -and !$fromRecommendation) {
        $RoomId = Resolve-DouyinPublicRoomId $RoomId
        $douyinInputLabel = if ($douyinRoomIsLink) { '公开房间链接' } else { "公开短房号 $RoomId" }
        Write-Output "抖音：使用${douyinInputLabel}直达原生直播，不经过 IPTV。"
    }

    if ($douyinOpenRecommendation) {
        $null = $card.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    } else {
        if (!$fromRecommendation -or $Site -ne 'twitch') { Invoke-Id 'live-search-open' }
        $roomInput = if ($Site -eq 'douyin') { $douyinRoomInput }
        elseif ($RoomId -match '^(?:https?://|//|[^/]+\.[^/]+/)') { $RoomId.Trim() }
        elseif ($Site -eq 'youtube' -and $RoomId -match '^/?(@|channel/|user/|c/)') { "https://www.youtube.com/$($RoomId.TrimStart('/'))" }
        else {
            $baseUrl = @{
                acfun = 'https://live.acfun.cn/live/'
                bilibili = 'https://live.bilibili.com/'
                douyu = 'https://www.douyu.com/'
                huya = 'https://www.huya.com/'
                twitch = 'https://www.twitch.tv/'
                youtube = 'https://www.youtube.com/watch?v='
            }
            $baseUrl[$Site] + $RoomId.Trim()
        }
        (Get-Input).SetValue($roomInput)
        if ($Site -eq 'douyin' -and !$douyinRoomIsLink) { Invoke-Id 'live-search-submit' }
    }
    Wait-Room
    if ($CheckRoomLinkButton) {
        $button = Find-Id 'live-copy-room-url'
        if ($button.Current.Name -cne '复制房间链接') { throw '公开房间链接按钮名称不符' }
        $null = $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
        Write-Output '已确认公开房间链接按钮可用，本项不写入系统剪贴板。'
    }
    if ($QualityPreference) { Confirm-InitialQuality }
    if ($ExpectOffline) {
        Wait-Relay $false
        if ($checkRemux) { Wait-Remux $false }
        Write-Output "${siteLabel}：未开播房间显示详情，没有开启中继。"
    } else {
        $port = Confirm-Playback
        if ($observe) {
            try {
                $onMidpoint = if ($CompareDisplayWake) { { Request-DisplayOn } } else { $null }
                Invoke-LiveObservation -App $app -RequestedSeconds $ObserveSeconds -EvidenceDir $EvidenceDir -SiteId $Site -SiteLabel $siteLabel -RoomId $RoomId -OnMidpoint $onMidpoint -ObserveVideoFrames:$ObserveVideoFrames
            } catch {
                if ($app.HasExited) { throw }
                $observationFailure = $_
                Write-Warning "长播未通过，继续检查退出释放和历史重开。$($_.Exception.Message)"
            }
        }
        Write-Output "${siteLabel}：从直播入口起播，原生媒体时钟推进。"
    }

    if ($AnchorFollows) {
        (Wait-AnchorToggle $false).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        $null = Wait-AnchorToggle $true
    }

    $switches = @(if ($SwitchQuality) { '画质' }; if ($SwitchSource) { '线路' })
    foreach ($setting in $switches) {
        $choice = $null
        try {
            $combo = Open-PlaybackCombo $setting
            $combo.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
            $option = Wait-Control {
                $args[0].ControlType -eq [Windows.Automation.ControlType]::ListItem -and
                    !$args[1].GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected
            } "另一项可用${setting}"
            $choice = $option.Current.Name
            $option.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
        } finally {
            Close-PlaybackSettings
        }
        if (!$choice) { throw "没有切换到另一项${setting}" }
        Write-Output "${siteLabel}：已请求切换${setting}到 $choice，等待新中继。"
        $port = Confirm-Playback -PreviousPort $port
        Wait-Room
        Confirm-PlaybackChoice $setting $choice
        Write-Output "${siteLabel}：${setting}切换到 $choice 后，只有新中继监听，媒体时钟继续推进。"
    }

    Invoke-Id 'live-back'
    if ($douyinOpenRecommendation) { $null = Find-Id 'live-search-open' }
    elseif ((Get-Input).Current.Value -ne $roomInput) { throw '返回大厅未保留先前输入' }
    Wait-Relay $false
    if ($checkRemux) { Wait-Remux $false }
    Invoke-Id 'nav-history'
    $checkHistory = @'
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    db.row_factory = sqlite3.Row
    rows = db.execute("SELECT room_id,title,user_name,watched_at FROM history WHERE site_id=?", (sys.argv[2],)).fetchall()
if len(rows) != 1:
    sys.exit(f"history rows: expected 1, got {len(rows)}")
missing = [key for key in rows[0].keys() if not rows[0][key]]
if missing:
    sys.exit("empty history fields: " + ", ".join(missing))
if sys.argv[2] == "huya" and rows[0]["room_id"] == "0":
    sys.exit("invalid Huya history room_id: 0")
print(rows[0]["room_id"])
'@
    $record = & $Python -c $checkHistory $db $Site
    if ($LASTEXITCODE -or !$record) { throw '隔离 SQLite 的观看历史未通过校验' }
    if ($Site -in @('acfun', 'bilibili') -and $fromRecommendation -and $record -cne $RoomId) { throw "${siteLabel}链接与保存的正式房号不一致" }
    if ($Site -eq 'douyin' -and $record -cne $RoomId) { throw '抖音历史房号与公开短房号不一致' }
    Write-Output "${siteLabel}：返回大厅保留输入并释放中继；隔离 SQLite 已写入房间 $record 的观看历史。"
    Invoke-Id "open-watch:${Site}:$record"
    Wait-Room -Reopened
    if ($Site -eq 'douyin') {
        if ($ExpectOffline) {
            Wait-Relay $false
            if ($checkRemux) { Wait-Remux $false }
        } else {
            $null = Confirm-Playback
        }
    }
    if ($QualityPreference) { Confirm-InitialQuality }
    if ($AnchorFollows) {
        $null = Wait-AnchorToggle $true
        $seedSibling = @'
import sqlite3, sys, time
db = sqlite3.connect(sys.argv[1]); key = tuple(sys.argv[2:4])
deadline = time.monotonic() + 10
while time.monotonic() < deadline:
    row = db.execute("SELECT f.user_name,h.user_name FROM follows f JOIN history h USING(site_id,room_id) WHERE f.site_id=? AND f.room_id=?", key).fetchone()
    if row:
        if not row[0] or row[0] != row[1]: sys.exit('saved name differs from room')
        break
    time.sleep(0.1)
else: sys.exit('missing saved follow')
with db:
    db.execute("INSERT INTO follows(site_id,room_id,user_name,face,tag_ids,auto_record,live_status,live_started_at,updated_at) VALUES(?,?,'Legacy','face','[\"keep\"]',1,1,123,456)", (sys.argv[4],key[1]))
'@
        & $Python -c $seedSibling $db $Site $record $siblingSite
        if ($LASTEXITCODE) { throw '关注记录未写入，或与房间主播不符' }
    }
    Invoke-Id 'live-back'
    $null = Find-Id "open-watch:${Site}:$record"
    Wait-Relay $false
    if ($checkRemux) { Wait-Remux $false }
    Write-Output "${siteLabel}：从 SQLite 历史再次打开房间，并返回历史。"
    if ($AnchorFollows) {
        Stop-App
        $app = Start-Process $exe -WorkingDirectory (Split-Path $exe) -PassThru
        Invoke-Id 'nav-follow'
        Select-Tab 'follow-tab-anchors'
        $null = Find-Id "anchor-follow-remove:${siblingSite}:$record"
        Invoke-Id "anchor-follow-open:${Site}:$record"
        Wait-Room -Reopened
        if ($Site -eq 'douyin') {
            if ($ExpectOffline) {
                Wait-Relay $false
                if ($checkRemux) { Wait-Remux $false }
            } else {
                $null = Confirm-Playback
            }
        }
        $null = Wait-AnchorToggle $true
        Invoke-Id 'live-back'
        if ($Site -eq 'douyin') {
            Wait-Relay $false
            if ($checkRemux) { Wait-Remux $false }
        }
        Invoke-Id "anchor-follow-remove:${Site}:$record"
        $checkRemoved = @'
import sqlite3, sys, time
db = sqlite3.connect(sys.argv[1]); deadline = time.monotonic() + 10
while time.monotonic() < deadline:
    rows = db.execute("SELECT site_id,room_id,user_name,face,tag_ids,auto_record,live_status,live_started_at,updated_at FROM follows").fetchall()
    if rows == [(sys.argv[3], sys.argv[2], 'Legacy', 'face', '["keep"]', 1, 1, 123, 456)]: break
    time.sleep(0.1)
else: sys.exit('unexpected rows after unfollow')
'@
        & $Python -c $checkRemoved $db $record $siblingSite
        if ($LASTEXITCODE) { throw '取消关注未生效，或误改了另一个平台的同房号记录' }
        Write-Output "${siteLabel}：房间关注写入隔离 SQLite；重启从关注列表进房并返回，取消后其它平台同房号记录全部字段保持不变。"
    }
    if ($observationFailure) { throw $observationFailure }
} finally {
    if ($displayKeepAwake) {
        $null = [LiveReleaseDisplayNative]::SetThreadExecutionState($previousExecutionState)
        $displayKeepAwake = $false
    }
    Stop-App
    $env:RLIVE_DB_PATH = $previousDb
    Remove-Item -LiteralPath $directory.FullName -Recurse -Force
}
