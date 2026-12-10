#Requires -Version 7.0
[CmdletBinding()]
param([string] $Python = 'python', [switch] $AnchorGroups)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient; Add-Type -AssemblyName UIAutomationTypes

$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$exe = Join-Path $repo '.nsh\out\rLiveN\rLiveN.exe'
$historySchema = Join-Path $repo 'crates\rlive-history\src\test_schema.sql'
$favoritesSchema = Join-Path $repo 'crates\rlive-iptv\src\favorites.sql'
$dir = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ('rlive-iptv-follow-' + [guid]::NewGuid()))
$db = Join-Path $dir.FullName 'rlive.db'
$previousDb = $env:RLIVE_DB_PATH
$env:RLIVE_DB_PATH = $db
$script:app = $null

$url = 'https://media.example.test/follow/shared.m3u8'
$fingerprint = 'f3c80e6f'
$chinese = 'chinese'
$mainland = 'mainland'
$legacyGroup = '旧分类'
$newGroup = '验收分组'
$renamedGroup = '验收分组已重命名'
$updatedAt = @{ chinese = 1700000000000; mainland = 1700000001000 }
$allSources = '全部来源'
$chineseSource = '中文频道'
$mainlandSource = '中国大陆'
$allGroups = '全部分组'
$ungrouped = '未分组'
$chineseCard = "iptv-follow-open:${chinese}:$fingerprint"
$mainlandCard = "iptv-follow-open:${mainland}:$fingerprint"
$mainlandRemove = "iptv-follow-remove:${mainland}:$fingerprint"

function Find-Ui {
    param([string] $Value, [string] $Property = 'AutomationId', [switch] $Absent)
    $propertyId = if ($Property -eq 'Name') { [Windows.Automation.AutomationElement]::NameProperty } else { [Windows.Automation.AutomationElement]::AutomationIdProperty }
    $condition = [Windows.Automation.PropertyCondition]::new($propertyId, $Value)
    $owner = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, $script:app.Id)
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        $script:app.Refresh()
        if ($script:app.HasExited) { throw "应用退出 $($script:app.ExitCode)，等待 $Value" }
        $windows = [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $owner)
        $matches = @($windows | ForEach-Object { $_.FindFirst([Windows.Automation.TreeScope]::Subtree, $condition) } | Where-Object { $_ })
        if (!$Absent) {
            $found = $matches | Where-Object { $_.Current.IsEnabled } | Select-Object -First 1
            if ($found) { return $found }
        } elseif ($windows.Count -gt 0 -and $matches.Count -eq 0) {
            return
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($Absent) { throw "控件仍然存在：$Value" }
    throw "找不到可用控件：$Value"
}

function Invoke-Ui([string] $Value, [string] $Property = 'AutomationId') {
    (Find-Ui $Value $Property).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
}

function Set-UiText([string] $Value, [string] $Text) {
    (Find-Ui $Value).GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($Text)
}

function Find-ComboBox([string] $Value) {
    $condition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty,
        [Windows.Automation.ControlType]::ComboBox
    )
    $owner = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ProcessIdProperty,
        $script:app.Id
    )
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        $script:app.Refresh()
        if ($script:app.HasExited) { throw "应用退出 $($script:app.ExitCode)，等待下拉框 $Value" }
        $windows = [Windows.Automation.AutomationElement]::RootElement.FindAll(
            [Windows.Automation.TreeScope]::Children,
            $owner
        )
        foreach ($window in $windows) {
            foreach ($combo in $window.FindAll(
                [Windows.Automation.TreeScope]::Subtree,
                $condition
            )) {
                if ($combo.Current.IsEnabled -and $combo.Current.Name -eq $Value) { return $combo }
            }
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "找不到可用的下拉框：$Value"
}

function Find-ListItem([string] $Value) {
    $condition = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ControlTypeProperty,
        [Windows.Automation.ControlType]::ListItem
    )
    $owner = [Windows.Automation.PropertyCondition]::new(
        [Windows.Automation.AutomationElement]::ProcessIdProperty,
        $script:app.Id
    )
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        $script:app.Refresh()
        if ($script:app.HasExited) { throw "应用退出 $($script:app.ExitCode)，等待列表项 $Value" }
        $windows = [Windows.Automation.AutomationElement]::RootElement.FindAll(
            [Windows.Automation.TreeScope]::Children,
            $owner
        )
        foreach ($window in $windows) {
            foreach ($item in $window.FindAll([Windows.Automation.TreeScope]::Subtree, $condition)) {
                if ($item.Current.IsEnabled -and $item.Current.Name -eq $Value) { return $item }
            }
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "找不到可用的列表项：$Value"
}

function Select-Option([string] $ComboBoxName, [string] $OptionName) {
    $trigger = Find-ComboBox $ComboBoxName
    try {
        $trigger.GetCurrentPattern(
            [Windows.Automation.ExpandCollapsePattern]::Pattern
        ).Expand()
    } catch {
        $trigger.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
    (Find-ListItem $OptionName).GetCurrentPattern(
        [Windows.Automation.SelectionItemPattern]::Pattern
    ).Select()
}

function New-Database {
    $code = @'
import pathlib, sqlite3, sys
db = sqlite3.connect(sys.argv[3])
for schema in sys.argv[1:3]:
    db.executescript(pathlib.Path(schema).read_text(encoding="utf-8"))
db.executescript("CREATE TABLE settings_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL); PRAGMA user_version = 9;")
db.executemany("INSERT INTO iptv_favorites (source_id, channel_url, channel_id, name, group_name, favorite_group_id, logo, protocol, headers, updated_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, '{}', ?)", [
    ("chinese", sys.argv[4], "legacy-chinese", "验收中文频道", "旧分类", 1700000000000),
    ("mainland", sys.argv[4], "legacy-mainland", "验收大陆频道", "旧分类", 1700000001000),
])
db.commit()
db.close()
'@
    & $Python -c $code $historySchema $favoritesSchema $db $url
    if ($LASTEXITCODE) { throw '创建隔离验收库失败' }
}

function Get-Database {
    $code = @'
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.row_factory = sqlite3.Row
print(json.dumps({
    "version": db.execute("PRAGMA user_version").fetchone()[0],
    "favorites": [dict(row) for row in db.execute("SELECT source_id, channel_url, channel_id, name, group_name, favorite_group_id, logo, protocol, headers, updated_at FROM iptv_favorites ORDER BY source_id, channel_url")],
    "groups": [dict(row) for row in db.execute("SELECT id, name FROM iptv_favorite_groups ORDER BY id")],
}))
db.close()
'@
    $output = & $Python -c $code $db
    if ($LASTEXITCODE) { throw '读取隔离验收库失败' }
    $state = $output | ConvertFrom-Json
    if ($state.version -ne 9) { throw "验收库 user_version 应为 9，实际为 $($state.version)" }
    return $state
}

function Wait-Database([scriptblock] $Condition, [string] $Step) {
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        $state = Get-Database
        if (& $Condition $state) { return $state }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "等待数据库状态超时：$Step"
}

function Assert-Favorite($State, [string] $Source, [string] $Name, $GroupId) {
    $row = @($State.favorites | Where-Object { $_.source_id -eq $Source })
    if ($row.Count -ne 1) { throw "来源 $Source 的频道数应为 1，实际为 $($row.Count)" }
    $expected = [ordered]@{
        source_id=$Source; channel_url=$url; channel_id="legacy-$Source"; name=$Name
        group_name=$legacyGroup; favorite_group_id=$GroupId; logo=$null; protocol=$null
        headers='{}'; updated_at=$updatedAt[$Source]
    }
    if (($row[0] | ConvertTo-Json -Compress) -ne ($expected | ConvertTo-Json -Compress)) {
        throw "来源 $Source 的关注快照发生变化"
    }
}

function Assert-Pair($State, $ChineseGroupId) {
    Assert-Favorite $State $chinese '验收中文频道' $ChineseGroupId
    Assert-Favorite $State $mainland '验收大陆频道' $null
}

function Start-App {
    $script:app = Start-Process $exe -WorkingDirectory (Split-Path $exe) -PassThru
    Invoke-Ui 'nav-follow'
    $null = Find-Ui 'iptv-follow-manage-groups'
}

function Open-Groups {
    Invoke-Ui 'iptv-follow-manage-groups'
    $null = Find-Ui 'iptv-follow-group-dialog-done'
}
function Close-Groups {
    Invoke-Ui 'iptv-follow-group-dialog-done'
    $null = Find-Ui 'iptv-follow-group-dialog-done' -Absent
}

function Stop-App {
    if (!$script:app -or $script:app.HasExited) { return }
    $null = $script:app.CloseMainWindow()
    if (!$script:app.WaitForExit(5000)) {
        $script:app.Kill()
        $script:app.WaitForExit()
    }
}

function Test-AnchorGroups {
    $seed = @'
import pathlib, sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    db.executescript(pathlib.Path(sys.argv[2]).read_text(encoding='utf-8'))
    db.executemany('INSERT INTO tags VALUES(?,?)', [('first','旧主组'),('keep','保留组')])
    db.executemany('INSERT INTO follows(site_id,room_id,user_name,face,auto_record,live_status,live_started_at,updated_at,tag_ids) VALUES(?,\'42\',?,\'portrait\',1,1,10,20,?)', [('huya','甲主播','["first","keep"]'),('douyu','乙主播','[]')])
'@
    & $Python -c $seed $db (Join-Path $repo 'crates/rlive-follow/src/follows.sql')
    if ($LASTEXITCODE) { throw '准备旧版主播记录失败' }
    $inspect = @'
import json, sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    rows = db.execute('SELECT site_id,room_id,user_name,face,auto_record,live_status,live_started_at,updated_at,tag_ids FROM follows ORDER BY site_id').fetchall()
    assert [row[:-1] for row in rows] == [('douyu','42','乙主播','portrait',1,1,10,20),('huya','42','甲主播','portrait',1,1,10,20)]
    print(json.dumps({'tags':dict(db.execute('SELECT name,id FROM tags')), 'douyu':json.loads(rows[0][-1]), 'huya':json.loads(rows[1][-1])}))
'@
    function Read-AnchorGroups {
        $json = & $Python -c $inspect $db
        if ($LASTEXITCODE) { throw '主播资料、自动录制或直播状态被改写' }
        return ($json | ConvertFrom-Json -AsHashtable)
    }
    $first = 'anchor-follow-remove:huya:42'
    $second = 'anchor-follow-remove:douyu:42'
    $filterName = '按分组筛选主播关注'
    function Select-AnchorTab {
        $tab = Find-Ui 'follow-tab-anchors'
        $selection = $null
        if ($tab.TryGetCurrentPattern([Windows.Automation.SelectionItemPattern]::Pattern, [ref]$selection)) {
            $selection.Select()
        } else {
            $tab.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
        }
    }
    Start-App
    Select-AnchorTab
    Select-Option $filterName '旧主组'
    $null = Find-Ui $first
    $null = Find-Ui $second -Absent
    Select-Option $filterName '未分组'
    $null = Find-Ui $second
    $null = Find-Ui $first -Absent
    if (((Read-AnchorGroups).huya -join ',') -ne 'first,keep') { throw '只读筛选改动了旧版标签' }
    Select-Option $filterName '全部分组'
    Invoke-Ui 'anchor-follow-manage-groups'
    Set-UiText 'anchor-follow-group-name-input' '验收主播组'
    Invoke-Ui 'anchor-follow-group-save'
    $null = Find-Ui '重命名分组 验收主播组' 'Name'
    $id = (Read-AnchorGroups).tags['验收主播组']
    if (!$id) { throw '缺少新建主播分组' }
    Invoke-Ui "anchor-follow-group-rename:$id"
    Set-UiText 'anchor-follow-group-name-input' '已改名主播组'
    Invoke-Ui 'anchor-follow-group-save'
    $null = Find-Ui '重命名分组 已改名主播组' 'Name'
    Invoke-Ui 'anchor-follow-group-dialog-done'
    Select-Option '移动 乙主播 到分组' '已改名主播组'
    Select-Option $filterName '已改名主播组'
    $null = Find-Ui $second
    $null = Find-Ui $first -Absent
    Stop-App
    Start-App
    Select-AnchorTab
    Select-Option $filterName '已改名主播组'
    $null = Find-Ui $second
    $null = Find-Ui $first -Absent
    $state = Read-AnchorGroups
    if ($state.tags['已改名主播组'] -ne $id -or ($state.douyu -join ',') -ne $id) { throw '重启后分组 ID 或主播归属错误' }
    Invoke-Ui 'anchor-follow-manage-groups'
    Invoke-Ui 'anchor-follow-group-delete:first'
    Invoke-Ui 'anchor-follow-group-delete-confirm-action'
    $null = Find-Ui 'anchor-follow-group-delete:first' -Absent
    Invoke-Ui 'anchor-follow-group-dialog-done'
    Select-Option $filterName '保留组'
    $null = Find-Ui $first
    $null = Find-Ui $second -Absent
    $state = Read-AnchorGroups
    if ($state.tags.Contains('旧主组') -or ($state.huya -join ',') -ne 'keep' -or ($state.douyu -join ',') -ne $id) { throw '删除分组未正确保留其余归属' }
    Assert-Pair (Get-Database) $null
    Write-Output '发布包：主播分组筛选、创建、改名、移动、重启和删除通过；旧标签按顺序保留，主播其他字段和 IPTV 收藏未变。'
}

try {
    New-Database
    if ($AnchorGroups) { Test-AnchorGroups; return }
    $state = Get-Database
    if (@($state.groups).Count -ne 0) { throw '验收库初始不应有分组' }
    Assert-Pair $state $null
    Write-Output "隔离验收库：$db"

    Start-App
    $null = Find-Ui $chineseCard
    $null = Find-Ui $mainlandCard

    Open-Groups
    Set-UiText 'iptv-follow-group-name-input' $newGroup
    Invoke-Ui 'iptv-follow-group-save'
    $state = Wait-Database {
        $groups = @($args[0].groups)
        $groups.Count -eq 1 -and [string] $groups[0].name -eq $newGroup
    } '创建分组'
    $groupId = [string] @($state.groups)[0].id
    $null = Find-Ui "iptv-follow-group-rename-$groupId"
    Assert-Pair $state $null
    Close-Groups

    Select-Option '移动 验收中文频道 到分组' $newGroup
    $state = Wait-Database {
        $row = @($args[0].favorites | Where-Object { $_.source_id -eq $chinese })
        $row.Count -eq 1 -and [string] $row[0].favorite_group_id -eq $groupId
    } '移动中文来源频道'
    Assert-Pair $state $groupId

    Open-Groups
    Invoke-Ui "iptv-follow-group-rename-$groupId"
    Set-UiText 'iptv-follow-group-name-input' $renamedGroup
    Invoke-Ui 'iptv-follow-group-save'
    $state = Wait-Database {
        $groups = @($args[0].groups)
        $groups.Count -eq 1 -and [string] $groups[0].id -eq $groupId -and
            [string] $groups[0].name -eq $renamedGroup
    } '重命名分组'
    $null = Find-Ui $renamedGroup 'Name'
    Assert-Pair $state $groupId
    Close-Groups

    Stop-App
    Start-App
    if (!(Find-Ui $chineseCard).Current.Name.Contains("分组 $renamedGroup")) {
        throw '重启后中文来源未读回重命名分组'
    }
    if (!(Find-Ui $mainlandCard).Current.Name.Contains('分组 未分组')) {
        throw '重启后大陆来源不应分组'
    }
    Assert-Pair (Get-Database) $groupId
    Write-Output '发布包：重启读回重命名分组与来源级归属。'

    Select-Option '按频道源筛选关注频道' $chineseSource
    $null = Find-Ui $chineseCard
    $null = Find-Ui $mainlandCard -Absent
    Select-Option '按频道源筛选关注频道' $allSources
    $null = Find-Ui $chineseCard
    $null = Find-Ui $mainlandCard

    Select-Option '按频道源筛选关注频道' $mainlandSource
    $null = Find-Ui $mainlandCard
    $null = Find-Ui $chineseCard -Absent
    Select-Option '按频道源筛选关注频道' $allSources
    $null = Find-Ui $chineseCard
    $null = Find-Ui $mainlandCard
    Write-Output '发布包：来源筛选分别隔离中文与大陆频道，恢复全部来源后双源可见。'

    Select-Option '按关注分组筛选频道' $renamedGroup
    $null = Find-Ui $chineseCard
    $null = Find-Ui $mainlandCard -Absent
    Select-Option '按关注分组筛选频道' $allGroups
    $null = Find-Ui $chineseCard
    $null = Find-Ui $mainlandCard

    Select-Option '按关注分组筛选频道' $ungrouped
    $null = Find-Ui $mainlandCard
    $null = Find-Ui $chineseCard -Absent
    Select-Option '按关注分组筛选频道' $allGroups
    $null = Find-Ui $chineseCard
    $null = Find-Ui $mainlandCard
    Write-Output '发布包：分组筛选分别隔离重命名分组与未分组，恢复全部分组后双源可见。'

    Open-Groups
    Invoke-Ui "iptv-follow-group-delete-$groupId"
    Invoke-Ui 'iptv-follow-group-delete-confirm-action'
    $state = Wait-Database {
        @($args[0].groups).Count -eq 0 -and
            @($args[0].favorites | Where-Object { $_.favorite_group_id }).Count -eq 0
    } '删除分组'
    Assert-Pair $state $null
    Close-Groups
    $null = Find-Ui $chineseCard
    $null = Find-Ui $mainlandCard
    Write-Output '发布包：删除分组后两条频道仍保留，SQL 中均未分组。'

    Invoke-Ui $mainlandRemove
    $state = Wait-Database {
        $favorites = @($args[0].favorites)
        $favorites.Count -eq 1 -and [string] $favorites[0].source_id -eq $chinese
    } '仅取消大陆来源关注'
    Assert-Favorite $state $chinese '验收中文频道' $null
    $null = Find-Ui $chineseCard
    $null = Find-Ui $mainlandCard -Absent
    Write-Output '发布包验收通过：跨源关注、分组迁移、重启读回、删组保留与单源取消关注均符合 SQL。'
} finally {
    Stop-App
    $env:RLIVE_DB_PATH = $previousDb
    Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue
}
