#Requires -Version 7.0
[CmdletBinding()]
param(
    [string] $Python = 'python',
    [switch] $ProxySettings,
    [switch] $ThemeSettings,
    [switch] $NewDatabase,
    [switch] $HistoryPlatforms,
    [switch] $HistoryRoomReturn,
    [switch] $LiveDefaultSite,
    [switch] $WindowHelpersOnly
)

$ErrorActionPreference = 'Stop'
if ([int]$ProxySettings.IsPresent + [int]$ThemeSettings.IsPresent + [int]$NewDatabase.IsPresent + [int]$HistoryPlatforms.IsPresent + [int]$HistoryRoomReturn.IsPresent + [int]$LiveDefaultSite.IsPresent -gt 1) { throw '请分别运行各项验收' }
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$exe = Join-Path $repo '.nsh\out\rLiveN\rLiveN.exe'
$historySchema = Join-Path $repo 'crates\rlive-history\src\test_schema.sql'
$favoritesSchema = Join-Path $repo 'crates\rlive-iptv\src\favorites.sql'
$url = 'https://iptv-org.github.io/iptv/languages/jpn.m3u'
$dir = $null
$previousProfile = @{}
$script:process = $null
$probe = $null
if (-not $WindowHelpersOnly) {
    $dir = New-Item -Type Directory -Path (Join-Path $env:TEMP ('rlive-settings-' + [guid]::NewGuid()))
    $previousDatabase = $env:RLIVE_DB_PATH
    $env:RLIVE_DB_PATH = Join-Path $dir.FullName 'rlive.db'
}

function Launch([string] $Destination = 'nav-iptv', [string] $Executable) {
    if (!$Executable) { $Executable = $exe }
    $script:process = Start-Process $Executable -WorkingDirectory (Split-Path $Executable) -PassThru
    if ($Destination) { Invoke-Control $Destination }
}

function Find-Control($value, $property = 'AutomationId', $timeout = 20) {
    $propertyId = if ($property -eq 'Name') { [Windows.Automation.AutomationElement]::NameProperty } else { [Windows.Automation.AutomationElement]::AutomationIdProperty }
    $condition = [Windows.Automation.PropertyCondition]::new($propertyId, $value)
    $deadline = [DateTime]::UtcNow.AddSeconds($timeout)
    do {
        $script:process.Refresh()
        if ($script:process.HasExited) { throw "应用退出 $($script:process.ExitCode)，正在等待 $value" }
        if ($script:process.MainWindowHandle -ne 0) {
            $root = [Windows.Automation.AutomationElement]::FromHandle($script:process.MainWindowHandle)
            $found = $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
            if ($found -and $found.Current.IsEnabled) { return $found }
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "找不到可用控件：$value"
}

function Wait-ControlExists($value, $property = 'AutomationId', $timeout = 20) {
    $propertyId = if ($property -eq 'Name') { [Windows.Automation.AutomationElement]::NameProperty } else { [Windows.Automation.AutomationElement]::AutomationIdProperty }
    $condition = [Windows.Automation.PropertyCondition]::new($propertyId, $value)
    $deadline = [DateTime]::UtcNow.AddSeconds($timeout)
    do {
        $script:process.Refresh()
        if ($script:process.HasExited) { throw "应用退出 $($script:process.ExitCode)，正在等待 $value" }
        if ($script:process.MainWindowHandle -ne 0) {
            $root = [Windows.Automation.AutomationElement]::FromHandle($script:process.MainWindowHandle)
            $found = $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
            if ($found) { return $found }
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "找不到控件：$value"
}

function Wait-ControlGone($value, $property = 'AutomationId', $timeout = 20) {
    $propertyId = if ($property -eq 'Name') { [Windows.Automation.AutomationElement]::NameProperty } else { [Windows.Automation.AutomationElement]::AutomationIdProperty }
    $condition = [Windows.Automation.PropertyCondition]::new($propertyId, $value)
    $deadline = [DateTime]::UtcNow.AddSeconds($timeout)
    do {
        $script:process.Refresh()
        if ($script:process.HasExited) { throw "应用退出 $($script:process.ExitCode)，正在等待 $value 消失" }
        if ($script:process.MainWindowHandle -ne 0) {
            $root = [Windows.Automation.AutomationElement]::FromHandle($script:process.MainWindowHandle)
            if (!$root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)) { return }
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "控件仍然存在：$value"
}

function Wait-ControlNamePrefix([string] $automationId, [string] $prefix, [int] $timeout = 20) {
    $condition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::AutomationIdProperty,
        $automationId
    )
    $deadline = [DateTime]::UtcNow.AddSeconds($timeout)
    do {
        $script:process.Refresh()
        if ($script:process.HasExited) { throw "应用退出 $($script:process.ExitCode)，正在等待 $automationId" }
        if ($script:process.MainWindowHandle -ne 0) {
            $root = [Windows.Automation.AutomationElement]::FromHandle($script:process.MainWindowHandle)
            $control = $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
            if (
                $control -and
                $control.Current.IsEnabled -and
                $control.Current.Name.StartsWith($prefix, [StringComparison]::Ordinal)
            ) {
                return $control
            }
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "控件 $automationId 的名称未以「$prefix」开头"
}

function Find-ChannelByName([string] $name, [int] $timeout = 40) {
    $buttonCondition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty,
        [Windows.Automation.ControlType]::Button
    )
    $deadline = [DateTime]::UtcNow.AddSeconds($timeout)
    do {
        $script:process.Refresh()
        if ($script:process.HasExited) { throw "应用退出 $($script:process.ExitCode)，正在等待频道 $name" }
        if ($script:process.MainWindowHandle -ne 0) {
            $root = [Windows.Automation.AutomationElement]::FromHandle($script:process.MainWindowHandle)
            $buttons = $root.FindAll([Windows.Automation.TreeScope]::Descendants, $buttonCondition)
            foreach ($button in $buttons) {
                try {
                    $current = $button.Current
                    if (
                        $current.IsEnabled -and
                        $current.Name.Contains($name, [StringComparison]::Ordinal) -and
                        ($current.Name.StartsWith('打开频道', [StringComparison]::Ordinal) -or
                            $current.Name.StartsWith('当前频道', [StringComparison]::Ordinal))
                    ) {
                        return $button
                    }
                } catch {
                    continue
                }
            }
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "找不到频道按钮：$name"
}

function Invoke-Control($value, $property = 'AutomationId') {
    $control = Find-Control $value $property
    $control.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
}

function Set-IptvCustomSource([string] $value) {
    $field = Find-Control 'iptv-m3u-url'
    $field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($value)
    Invoke-Control 'iptv-m3u-save'
    $expected = if ([string]::IsNullOrEmpty($value)) { '自定义 M3U 地址已清除' } else { '自定义 M3U 地址已保存' }
    $null = Find-Control $expected 'Name'
}

function Open-IptvSourceSettings {
    Invoke-Control 'nav-settings'
    Invoke-Control 'settings-open-network'
    $null = Find-Control 'iptv-m3u-url'
}

function Wait-ChannelNameChange([string] $automationId, [string] $previous, [int] $timeout = 40) {
    $condition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::AutomationIdProperty,
        $automationId
    )
    $deadline = [DateTime]::UtcNow.AddSeconds($timeout)
    do {
        $script:process.Refresh()
        if ($script:process.HasExited) { throw "应用退出 $($script:process.ExitCode)，正在等待频道更新" }
        if ($script:process.MainWindowHandle -ne 0) {
            $root = [Windows.Automation.AutomationElement]::FromHandle($script:process.MainWindowHandle)
            $control = $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
            if ($control -and $control.Current.IsEnabled -and $control.Current.Name -and $control.Current.Name -ne $previous) {
                return $control
            }
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "频道 $automationId 未从 $previous 更新"
}

function Get-FavoriteToggleId($channel) {
    $channelId = $channel.Current.AutomationId
    $prefix = 'iptv-channel-'
    if (!$channelId.StartsWith($prefix, [StringComparison]::Ordinal)) {
        throw "频道控件标识无效：$channelId"
    }
    return 'iptv-favorite-toggle-' + $channelId.Substring($prefix.Length)
}

function Stop-App {
    if ($script:process -and !$script:process.HasExited) {
        $null = $script:process.CloseMainWindow()
        if (!$script:process.WaitForExit(5000)) { $script:process.Kill(); $script:process.WaitForExit() }
    }
}

function Db-Value {
    $output = & $python -c 'import sqlite3, sys, json; db=sqlite3.connect(sys.argv[1]); raw=db.execute("SELECT value FROM settings_kv WHERE key=?", ("app_settings",)).fetchone(); print(json.loads(raw[0])["iptv_custom_m3u_url"])' $env:RLIVE_DB_PATH
    if ($LASTEXITCODE) { throw '读取验收库失败' }
    return $output
}

function Favorite-Snapshot {
    $code = @'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
row = db.execute(
    """
    SELECT source_id, channel_url, channel_id, name, group_name,
           favorite_group_id, logo, protocol, headers, updated_at
    FROM iptv_favorites
    ORDER BY updated_at DESC
    LIMIT 1
    """
).fetchone()
if row is None:
    print("null")
else:
    count = db.execute("SELECT COUNT(*) FROM iptv_favorites").fetchone()[0]
    print(json.dumps({
        "row_count": count,
        "source_id": row[0],
        "channel_url": row[1],
        "channel_id": row[2],
        "name": row[3],
        "group_name": row[4],
        "favorite_group_id": row[5],
        "logo": row[6],
        "protocol": row[7],
        "headers": row[8],
        "updated_at": row[9],
    }, ensure_ascii=False))
'@
    $output = & $python -c $code $env:RLIVE_DB_PATH
    if ($LASTEXITCODE) { throw '读取 IPTV 收藏失败' }
    if ($output -eq 'null') { return $null }
    return ($output | ConvertFrom-Json)
}

function Wait-Favorite([bool] $present, [int] $timeout = 20) {
    $deadline = [DateTime]::UtcNow.AddSeconds($timeout)
    do {
        $snapshot = Favorite-Snapshot
        if (($null -ne $snapshot) -eq $present) { return $snapshot }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw $(if ($present) { '收藏未写入验收库' } else { '收藏未从验收库删除' })
}

function Assert-FavoriteUniqueKey {
    $code = @'
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.execute("BEGIN")
try:
    db.execute("INSERT INTO iptv_favorites SELECT * FROM iptv_favorites LIMIT 1")
except sqlite3.IntegrityError:
    db.rollback()
    print("unique")
else:
    db.rollback()
    raise SystemExit("duplicate insert unexpectedly succeeded")
'@
    $output = & $python -c $code $env:RLIVE_DB_PATH
    if ($LASTEXITCODE -or $output -ne 'unique') { throw 'IPTV 收藏唯一键校验失败' }
}

$createDatabase = @'
import pathlib, sqlite3, sys
db = sqlite3.connect(sys.argv[3])
for path in sys.argv[1:3]:
    db.executescript(pathlib.Path(path).read_text(encoding="utf-8"))
db.executescript("PRAGMA user_version=9; CREATE TABLE settings_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);")
db.close()
'@

if ($WindowHelpersOnly) { return }

function Select-ViewTab([string] $View) {
    $tab = Find-Control $View
    $pattern = $null
    if ($tab.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
        $pattern.Select()
    } else {
        $tab.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
}

function Wait-LiveSite([string] $Site) {
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        $tab = Find-Control "live-site-$Site"
        if ($tab.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected) { return }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "直播平台未选中：$Site"
}

function Test-HistoryRoomReturn {
    $seed = @'
import sqlite3, sys, time
now = int(time.time() * 1000)
rows = [('bilibili','返回核对',now), ('bilibili','不匹配',now), ('huya','返回核对其他平台',now), ('bilibili','返回核对旧记录',now-10*86400000)] if sys.argv[2]=='seed' else [('bilibili','返回核对新增',now)]
with sqlite3.connect(sys.argv[1]) as db:
    db.executemany("INSERT INTO danmaku_send_history(site_id,content,sent_at,room_id,room_title) VALUES(?,?,?,'3','测试房间')", rows)
'@
    function Add-ReturnRows([string] $Action) {
        & $Python -c $seed $env:RLIVE_DB_PATH $Action
        if ($LASTEXITCODE) { throw '写入隔离弹幕历史失败' }
    }
    function Choose-Filter([string] $Label, [string] $Title) {
        (Find-Control $Label 'Name').GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
        $condition = [Windows.Automation.AndCondition]::new(
            [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::ListItem),
            [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, $Title))
        $root = [Windows.Automation.AutomationElement]::FromHandle($script:process.MainWindowHandle)
        $deadline = [DateTime]::UtcNow.AddSeconds(5)
        do {
            $item = $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
            if ($item) { $item.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select(); return }
            Start-Sleep -Milliseconds 100
        } while ([DateTime]::UtcNow -lt $deadline)
        throw "找不到筛选项：$Title"
    }
    function Assert-ReturnFilters {
        if ((Find-Control 'history-search').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -cne '返回核对') { throw '关键词未保留' }
        $null = Find-Control '返回核对' 'Name'
        foreach ($name in '不匹配','返回核对其他平台','返回核对旧记录') { Wait-ControlGone $name 'Name' }
    }
    Add-ReturnRows seed
    Launch 'nav-history'
    Select-ViewTab 'history-tab-danmaku'
    Choose-Filter '按日期筛选' '近 7 天'
    Choose-Filter '按平台筛选' 'B站'
    (Find-Control 'history-search').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue('返回核对')
    Assert-ReturnFilters
    Write-Output '进房前：弹幕记录匹配关键词、日期和平台，三条对照记录均不可见。'
    Invoke-Control '打开 测试房间' 'Name'
    (Find-Control 'live-player-stage').SetFocus()
    Add-ReturnRows append
    Invoke-Control 'live-back'
    Assert-ReturnFilters
    $null = Find-Control '返回核对新增' 'Name'
    Invoke-Control 'nav-settings'
    Invoke-Control 'nav-history'
    if ((Find-Control 'history-search').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value) { throw '重新导航仍保留旧关键词' }
    $null = Wait-ControlExists 'history-tab-watch'
    Wait-ControlGone '返回核对新增' 'Name'
    Write-Output '弹幕历史进房返回后恢复页签和三项筛选，显示离页后的新增记录；侧栏重新进入历史时筛选重置。'
}

function Test-HistoryPlatforms {
    $stateScript = @'
import json, pathlib, sqlite3, sys, time
with sqlite3.connect(sys.argv[1]) as db:
    if sys.argv[2] == 'seed':
        db.executescript(pathlib.Path(sys.argv[3]).read_text(encoding='utf-8'))
        now = int(time.time() * 1000)
        for site in ('acfun', 'huya'):
            db.execute('INSERT INTO follows(site_id,room_id,user_name,updated_at) VALUES(?,?,?,?)', (site, '42',site+'主播',now))
            db.execute('INSERT INTO history(site_id,room_id,title,user_name,watched_at) VALUES(?,?,?,?,?)', (site, '42', site+'直播', '主播', now))
            db.execute('INSERT INTO danmaku_send_history(site_id,content,sent_at) VALUES(?,?,?)', (site, site+'弹幕', now))
        for kind, oid in [('acfun','ac-42'), ('ugc','unique-71'), ('pgc','unique-72')]:
            db.execute('INSERT INTO video_history(kind,oid,title,watched_at) VALUES(?,?,?,?)', (kind,oid,kind+'视频',now))
        changed = db.execute("UPDATE settings_kv SET value=json_set(value,'$.disabled_site_ids',json(?),'$.default_site','huya','$.theme','dark') WHERE key='app_settings'", (json.dumps(['acfun','douyu','douyin','twitch','youtube']),))
        assert changed.rowcount == 1
    settings = json.loads(db.execute("SELECT value FROM settings_kv WHERE key='app_settings'").fetchone()[0])
    active = set(['acfun','huya','bilibili','douyu','douyin','twitch','youtube']) - set(settings.pop('disabled_site_ids'))
    default = settings.pop('default_site')
    assert sorted(active) == sorted(sys.argv[4].split(',')), active
    assert default == sys.argv[5], default
    rows = [db.execute('SELECT * FROM '+table+' ORDER BY rowid').fetchall() for table in ('history','video_history','danmaku_send_history','follows')]
    print(json.dumps([rows, settings],sort_keys=True))
'@
    function Get-HistoryState([string] $Action, [string] $Active, [string] $DefaultSite) {
        $result = & $Python -c $stateScript $env:RLIVE_DB_PATH $Action (Join-Path $repo 'crates/rlive-follow/src/follows.sql') $Active $DefaultSite
        if ($LASTEXITCODE) { throw "隔离数据库操作失败：$Action" }
        return $result
    }
    Launch 'nav-settings'
    Invoke-Control 'settings-open-network'
    Invoke-Control 'proxy-mode-off'
    Invoke-Control 'proxy-save'
    $null = Find-Control '代理设置已保存' 'Name'
    Stop-App
    $before = Get-HistoryState 'seed' 'huya,bilibili' 'huya'
    Launch 'nav-history'
    $null = Find-Control '删除 huya直播 的观看记录' 'Name'
    Wait-ControlGone '删除 acfun直播 的观看记录' 'Name'
    Select-ViewTab 'history-tab-danmaku'
    $null = Wait-ControlExists 'huya弹幕' 'Name'
    Wait-ControlGone 'acfun弹幕' 'Name'
    Select-ViewTab 'history-tab-video'
    $ugc = 'delete-video:video:ugc:unique-71'
    $pgc = 'delete-video:video:pgc:unique-72'
    $acfun = 'delete-video:video:acfun:ac-42'
    $null = Find-Control $ugc
    $null = Find-Control $pgc
    Wait-ControlGone $acfun
    (Find-Control 'history-search').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue('unique-72')
    Wait-ControlGone $ugc
    $null = Find-Control $pgc
    if ($before -cne (Get-HistoryState 'inspect' 'huya,bilibili' 'huya')) { throw '隐藏平台或搜索改写了隔离数据库' }
    Invoke-Control 'nav-follow'
    Select-ViewTab 'follow-tab-anchors'
    $null = Find-Control 'anchor-follow-remove:huya:42'
    Wait-ControlGone 'anchor-follow-remove:acfun:42'
    Invoke-Control 'nav-settings'
    Invoke-Control 'settings-open-platform'
    function Switch-Platform([string] $Site) {
        $control = Find-Control "platform-enabled:$Site"
        $pattern = $null
        if ($control.TryGetCurrentPattern([Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { $pattern.Toggle() }
        else { $control.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
    }
    Switch-Platform 'huya'
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        $last = Wait-ControlExists 'platform-enabled:bilibili'
        if (!$last.Current.IsEnabled -and (Wait-ControlExists 'platform-enabled:acfun').Current.IsEnabled) { break }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($last.Current.IsEnabled) { throw '最后一个平台的开关应禁用' }
    if ($before -cne (Get-HistoryState 'inspect' 'bilibili' 'bilibili')) { throw '停用默认平台时产生了无关改写' }
    Invoke-Control 'nav-live'
    $null = Find-Control 'live-site-bilibili'
    Wait-ControlGone 'live-site-huya'
    Invoke-Control 'nav-settings'
    Invoke-Control 'settings-open-platform'
    Switch-Platform 'acfun'
    $null = Find-Control 'platform-enabled:bilibili'
    if ($before -cne (Get-HistoryState 'inspect' 'acfun,bilibili' 'bilibili')) { throw '启用 AcFun 时产生了无关改写' }
    Invoke-Control 'nav-live'
    $null = Find-Control 'live-site-acfun'
    Wait-ControlGone 'live-site-huya'
    Invoke-Control 'nav-follow'
    Select-ViewTab 'follow-tab-anchors'
    $null = Find-Control 'anchor-follow-remove:acfun:42'
    Wait-ControlGone 'anchor-follow-remove:huya:42'
    Invoke-Control 'nav-history'
    $null = Find-Control '删除 acfun直播 的观看记录' 'Name'
    Wait-ControlGone '删除 huya直播 的观看记录' 'Name'
    Stop-App
    Launch 'nav-history'
    $null = Find-Control '删除 acfun直播 的观看记录' 'Name'
    Wait-ControlGone '删除 huya直播 的观看记录' 'Name'
    Select-ViewTab 'history-tab-video'
    $null = Find-Control $acfun
    $null = Find-Control $ugc
    $null = Find-Control $pgc
    $combo = Find-Control '按平台筛选' 'Name'
    $combo.GetCurrentPattern([Windows.Automation.ExpandCollapsePattern]::Pattern).Expand()
    $conditions = [Windows.Automation.AndCondition]::new(
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty, 'AcFun'),
        [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty, [Windows.Automation.ControlType]::ListItem))
    $owner = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, $script:process.Id)
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        foreach ($window in [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $owner)) {
            $item = $window.FindFirst([Windows.Automation.TreeScope]::Descendants, $conditions)
            if ($item) { break }
        }
        if ($item) { break }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    if (!$item) { throw '缺少 AcFun 平台选项' }
    $item.GetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern).Select()
    Wait-ControlGone $pgc
    Wait-ControlGone $ugc
    $null = Find-Control $acfun
    Stop-App
    if ($before -cne (Get-HistoryState 'inspect' 'acfun,bilibili' 'bilibili')) { throw '视频平台筛选改写了隔离数据库' }
    Write-Output '发布包：平台开关、默认平台回退、最后一项保护、直播入口、主播关注和历史筛选通过。重启后设置保留，记录及无关设置未变。'
}

try {
    if ($NewDatabase) {
        $install = Join-Path $dir.FullName 'installed'
        New-Item -Type Directory -Path $install | Out-Null
        Copy-Item -Path (Join-Path (Split-Path $exe) '*') -Destination $install -Recurse
        $exe = Join-Path $install 'rLiveN.exe'
        foreach ($name in @('APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'RLIVE_DATA_DIR')) {
            $previousProfile[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
            if ($name -eq 'RLIVE_DATA_DIR') { Remove-Item "Env:$name" -ErrorAction SilentlyContinue }
            else { [Environment]::SetEnvironmentVariable($name, (Join-Path $dir.FullName $name), 'Process') }
        }
        $env:RLIVE_DB_PATH = $null
        $fresh = Join-Path $env:APPDATA 'rliven'
        $freshDatabase = Join-Path $fresh 'rlive.db'
        Launch 'nav-live'
        $null = Find-Control 'live-site-huya'
        Invoke-Control 'nav-history'
        $null = Find-Control 'create-local-database'
        if (Test-Path -LiteralPath $fresh) { throw '明确创建前不应生成数据目录或文件' }
        Invoke-Control 'create-local-database'
        $null = Wait-ControlExists '暂无观看记录' 'Name'
        $schemaCheck = @'
import pathlib, sqlite3, sys
uri = pathlib.Path(sys.argv[1]).as_uri() + '?mode=ro'
with sqlite3.connect(uri, uri=True) as db:
    assert db.execute('pragma user_version').fetchone() == (9,)
    assert db.execute('pragma quick_check').fetchall() == [('ok',)]
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='table'")}
    expected = set('history video_history danmaku_send_history danmaku_favorites follows tags settings_kv cookies iptv_favorites iptv_favorite_groups video_follows video_follow_groups recording_watch_progress bilibili_app_auth'.split())
    assert expected <= tables, sorted(expected - tables)
    triggers = {row[0] for row in db.execute("SELECT name FROM sqlite_schema WHERE type='trigger'")}
    assert {table + '_prune_after_insert' for table in ('history', 'video_history', 'recording_watch_progress')} <= triggers
'@
        & $Python -c $schemaCheck $freshDatabase
        if ($LASTEXITCODE) { throw '新库的版本、表或修剪触发器校验失败' }
        Invoke-Control 'nav-settings'
        Invoke-Control 'settings-open-appearance'
        Invoke-Control 'theme-dark'
        $null = Wait-ControlNamePrefix 'appearance-toggle' '切换为浅色模式'
        $confirmTheme = @'
import json, pathlib, sqlite3, sys, time
with sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri() + '?mode=ro', uri=True) as db:
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        row = db.execute("SELECT value FROM settings_kv WHERE key='app_settings'").fetchone()
        if row and json.loads(row[0])['theme'] == 'dark': break
        time.sleep(0.1)
    else: sys.exit('theme not persisted')
'@
        & $Python -c $confirmTheme $freshDatabase
        if ($LASTEXITCODE) { throw '新库未能保存设置' }
        Stop-App
        Launch 'nav-history'
        $null = Wait-ControlExists '暂无观看记录' 'Name'
        $null = Wait-ControlNamePrefix 'appearance-toggle' '切换为浅色模式'
        Stop-App
        $env:RLIVE_DB_PATH = Join-Path $dir.FullName 'contended.db'
        Launch 'nav-history'
        $null = Find-Control 'create-local-database'
        & $Python -c 'import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.executescript("CREATE TABLE keep_me(value); INSERT INTO keep_me VALUES(42); PRAGMA user_version=42;"); db.close()' $env:RLIVE_DB_PATH
        if ($LASTEXITCODE) { throw '无法准备竞争写入的测试库' }
        $before = [Convert]::ToBase64String([IO.File]::ReadAllBytes($env:RLIVE_DB_PATH))
        Invoke-Control 'create-local-database'
        $null = Wait-ControlExists 'database-create-error'
        Stop-App
        if ($before -cne [Convert]::ToBase64String([IO.File]::ReadAllBytes($env:RLIVE_DB_PATH))) { throw '并发出现的其他数据库被改写' }
        Write-Output '发布包：点创建前无目录；建库后历史为空、结构完整，主题重启恢复；目标已被占用时明确报错，原文件不变。'
        return
    }
    & $python -c $createDatabase $historySchema $favoritesSchema $env:RLIVE_DB_PATH
    if ($LASTEXITCODE) { throw '创建验收库失败' }

    if ($HistoryPlatforms) { Test-HistoryPlatforms; return }
    if ($HistoryRoomReturn) { Test-HistoryRoomReturn; return }
    if ($LiveDefaultSite) {
        Launch 'nav-settings'
        Invoke-Control 'settings-open-network'
        Invoke-Control 'proxy-mode-off'
        Invoke-Control 'proxy-save'
        $null = Find-Control '代理设置已保存' 'Name'
        Stop-App
        $template = $env:RLIVE_DB_PATH
        $preference = @'
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    if len(sys.argv) > 2:
        db.execute("UPDATE settings_kv SET value=json_set(value,'$.default_site',?) WHERE key='app_settings'", (sys.argv[2],))
    print(db.execute("SELECT value FROM settings_kv WHERE key='app_settings'").fetchone()[0])
'@
        foreach ($site in @('huya', 'youtube')) {
            $env:RLIVE_DB_PATH = Join-Path $dir.FullName ($site + '.db')
            Copy-Item $template $env:RLIVE_DB_PATH
            $before = & $Python -c $preference $env:RLIVE_DB_PATH $site
            if ($LASTEXITCODE) { throw '隔离库设置准备失败' }
            Launch 'nav-live'
            Wait-LiveSite $site
            $after = & $Python -c $preference $env:RLIVE_DB_PATH
            if ($LASTEXITCODE -or $before -cne $after) { throw '浏览大厅改写了隔离库的平台设置' }
            Select-ViewTab 'live-site-douyu'
            Wait-LiveSite 'douyu'
            $checkSwitch = @'
import json, sqlite3, sys, time
expected = json.load(sys.stdin)
expected['default_site'] = 'douyu'
with sqlite3.connect(sys.argv[1]) as db:
    deadline = time.monotonic() + 8
    while True:
        actual = json.loads(db.execute("SELECT value FROM settings_kv WHERE key='app_settings'").fetchone()[0])
        if actual['default_site'] == 'douyu': break
        if time.monotonic() >= deadline: sys.exit('manual default not saved: ' + actual['default_site'])
        time.sleep(0.1)
    if expected != actual: sys.exit('unrelated settings changed')
'@
            $before | & $Python -c $checkSwitch $env:RLIVE_DB_PATH
            if ($LASTEXITCODE) { throw '手动切站没有单独保存默认平台' }
            Stop-App
            Launch 'nav-live'
            Wait-LiveSite 'douyu'
            Stop-App
            Write-Output "从 $site 切换到斗鱼：仅 default_site 变化，重启后仍为斗鱼。"
        }
        $env:RLIVE_DB_PATH = Join-Path $dir.FullName 'missing.db'
        Launch 'nav-live'
        Select-ViewTab 'live-site-huya'
        Wait-LiveSite 'huya'
        Stop-App
        if (Test-Path -LiteralPath $env:RLIVE_DB_PATH) { throw '无库切站意外创建了文件' }
        Write-Output '无库时可切换到虎牙，没有创建数据库。'
        return
    }

    if ($ThemeSettings) {
        $checkTheme = @'
import json, sqlite3, sys, time
db = sqlite3.connect(sys.argv[1])
deadline = time.monotonic() + 10
while time.monotonic() < deadline:
    row = db.execute("SELECT value FROM settings_kv WHERE key='app_settings'").fetchone()
    if row:
        settings = json.loads(row[0])
        if settings.pop('theme') == sys.argv[2]:
            print(json.dumps(settings, sort_keys=True))
            break
    time.sleep(0.1)
else:
    sys.exit('theme not persisted')
'@
        Launch 'nav-settings'
        Invoke-Control 'settings-open-network'
        Invoke-Control 'proxy-mode-off'
        Invoke-Control 'proxy-save'
        $null = Find-Control '代理设置已保存' 'Name'
        Invoke-Control 'settings-network-back'
        $baseline = & $Python -c $checkTheme $env:RLIVE_DB_PATH system
        if ($LASTEXITCODE) { throw '无法读取初始主题' }
        foreach ($mode in @('dark', 'light', 'system')) {
            if ($mode -eq 'light') { Invoke-Control 'appearance-toggle' }
            else {
                Invoke-Control 'settings-open-appearance'
                Invoke-Control "theme-$mode"
            }
            $current = & $Python -c $checkTheme $env:RLIVE_DB_PATH $mode
            if ($LASTEXITCODE -or $current -cne $baseline) { throw "主题 $mode 未正确保存或改动了其他设置" }
            Stop-App
            Launch 'nav-settings'
            if ($mode -ne 'system') {
                $label = if ($mode -eq 'dark') { '切换为浅色模式' } else { '切换为深色模式' }
                $null = Wait-ControlNamePrefix 'appearance-toggle' $label
            }
        }
        Write-Output '发布包：深色、侧栏切换浅色、跟随系统均已写入；重启恢复明暗配色，其他设置未变。'
        return
    }

    if ($ProxySettings) {
        $portFile = Join-Path $dir.FullName 'port.txt'
        $probeScript = Join-Path $PSScriptRoot 'proxy_playlist_probe.py'
        $probe = Start-Process $Python -ArgumentList "`"$probeScript`" `"$portFile`"" -PassThru -WindowStyle Hidden
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        while (!(Test-Path -LiteralPath $portFile)) {
            if ($probe.HasExited -or [DateTime]::UtcNow -gt $deadline) { throw '本机频道源未启动' }
            Start-Sleep -Milliseconds 100
        }
        $port = [int](Get-Content -LiteralPath $portFile)
        $address = "127.0.0.1:$port"
        Launch 'nav-settings'
        Invoke-Control 'settings-open-network'
        Invoke-Control 'proxy-mode-custom'
        (Find-Control 'proxy-address').GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($address)
        Invoke-Control 'proxy-save'
        $null = Find-Control '代理设置已保存' 'Name'
        Stop-App
        Launch 'nav-settings'
        Invoke-Control 'settings-open-network'
        $null = Find-Control 'proxy-address'
        $verifyProxy = @'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
settings = json.loads(db.execute("SELECT value FROM settings_kv WHERE key='app_settings'").fetchone()[0])
assert settings['proxy_mode'] == sys.argv[2] and settings['proxy'].rstrip('/') == 'http://' + sys.argv[3]
'@
        & $Python -c $verifyProxy $env:RLIVE_DB_PATH custom $address
        if ($LASTEXITCODE) { throw '重启后代理设置与隔离库不符' }
        Set-IptvCustomSource "http://$address/list.m3u"
        Invoke-Control 'nav-iptv'
        $null = Wait-ControlExists 'iptv-source-custom' 'AutomationId' 30
        Invoke-Control 'iptv-source-custom'
        $null = Find-ChannelByName 'ProxyChannel'
        Invoke-Control 'nav-settings'
        Invoke-Control 'settings-open-network'
        Invoke-Control 'proxy-mode-off'
        Invoke-Control 'proxy-save'
        $null = Find-Control '代理设置已保存' 'Name'
        & $Python -c $verifyProxy $env:RLIVE_DB_PATH off $address
        if ($LASTEXITCODE) { throw '关闭代理后未保留自定义地址' }
        Invoke-Control 'nav-iptv'
        Invoke-Control 'iptv-source-custom'
        $null = Find-ChannelByName 'DirectChannel'
        Write-Output '发布包：重启读回自定义代理，频道请求经代理送达；关闭后同一地址改为直连，旧代理地址保留。'
        return
    }

    Launch
    Open-IptvSourceSettings
    Set-IptvCustomSource $url
    Invoke-Control 'nav-iptv'
    $null = Wait-ControlExists 'iptv-source-custom' 'AutomationId' 30
    if ((Db-Value) -ne $url) { throw '保存后的数据库值不符' }
    Write-Output '发布包：已从窗口保存，并校验数据库中的地址。'

    $firstChannel = Find-Control 'iptv-channel-0' 'AutomationId' 40
    $firstChannelLabel = $firstChannel.Current.Name
    $firstToggleId = Get-FavoriteToggleId $firstChannel

    $favoriteStartedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $follow = Wait-ControlNamePrefix $firstToggleId '关注 '
    $follow.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    $null = Wait-ControlNamePrefix $firstToggleId '取消关注 '
    $favoriteFinishedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()

    $favorite = Wait-Favorite $true
    if (!$favorite -or $favorite.source_id -ne 'chinese') { throw '首个中文频道未保存到中文来源' }
    if ($favorite.row_count -ne 1) { throw "收藏行数应为 1，实际为 $($favorite.row_count)" }
    if (!$firstChannelLabel.Contains($favorite.name, [StringComparison]::Ordinal)) { throw '收藏快照与窗口中的首个频道不符' }
    $timestamp = [long]$favorite.updated_at
    if ($timestamp -lt ($favoriteStartedAt - 2000) -or $timestamp -gt ($favoriteFinishedAt + 2000)) {
        throw "收藏时间戳不在本次操作范围内：$timestamp"
    }
    Assert-FavoriteUniqueKey
    $favoriteJson = $favorite | ConvertTo-Json -Compress -Depth 8
    Write-Output "发布包：已关注首个中文频道，唯一键成立，时间戳为 $timestamp。"

    Stop-App
    Launch
    $restoredChannel = Find-ChannelByName $favorite.name
    $restoredToggleId = Get-FavoriteToggleId $restoredChannel
    $unfollow = Wait-ControlNamePrefix $restoredToggleId '取消关注 '
    $restored = Wait-Favorite $true
    if (($restored | ConvertTo-Json -Compress -Depth 8) -ne $favoriteJson) {
        throw '重启后的收藏快照或时间戳发生了变化'
    }
    $unfollow.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    $null = Wait-ControlNamePrefix $restoredToggleId '关注 '
    $null = Wait-Favorite $false

    $null = Find-Control 'iptv-source-custom'
    $defaultChannel = (Find-Control 'iptv-channel-0' 'AutomationId' 40).Current.Name
    Write-Output '发布包：重启后默认来源频道心形恢复为已关注，收藏快照与时间戳不变，取消后心形恢复为未关注，记录已删除。'

    Open-IptvSourceSettings
    $field = Find-Control 'iptv-m3u-url'
    if ($field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value -ne $url) { throw '重启后的地址不符' }
    Invoke-Control 'nav-iptv'
    $null = Wait-ControlExists 'iptv-source-custom' 'AutomationId' 30
    Invoke-Control 'iptv-source-custom'
    $customChannel = (Wait-ChannelNameChange 'iptv-channel-0' $defaultChannel 40).Current.Name
    if (!$customChannel -or $customChannel -eq $defaultChannel) { throw '自定义列表未出现不同的首个频道' }
    Write-Output '发布包：重启读回地址，手动切换自定义源，真实网络返回频道。'

    Open-IptvSourceSettings
    Set-IptvCustomSource ''
    if ((Db-Value) -ne 'None') { throw '清除后的数据库值不为空' }
    Invoke-Control 'nav-iptv'
    Wait-ControlGone 'iptv-source-custom' 'AutomationId' 30
    Write-Output '发布包：清除成功，数据库字段已置空。'
} finally {
    Stop-App
    foreach ($name in $previousProfile.Keys) {
        if ($null -eq $previousProfile[$name]) { Remove-Item "Env:$name" -ErrorAction SilentlyContinue }
        else { [Environment]::SetEnvironmentVariable($name, $previousProfile[$name], 'Process') }
    }
    if ($probe -and !$probe.HasExited) { $probe.Kill(); $probe.WaitForExit() }
    $env:RLIVE_DB_PATH = $previousDatabase
    Remove-Item $dir.FullName -Recurse -Force
}
