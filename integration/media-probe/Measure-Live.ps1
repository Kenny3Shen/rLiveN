#Requires -Version 7.0

[CmdletBinding(DefaultParameterSetName = 'Live')]
param(
    [Parameter(Mandatory = $true, Position = 0, ParameterSetName = 'Live')]
    [string] $HlsUrl,

    [Parameter(Mandatory = $true, ParameterSetName = 'Replay')]
    [string] $ReplaySamples,

    [ValidateRange(1, 86400)]
    [int] $Seconds = 660,

    [ValidateRange(250, 60000)]
    [int] $SampleMs = 1000,

    [ValidateRange(5, 600)]
    [int] $FirstProgressTimeoutSec = 60,

    [ValidateRange(1000, 60000)]
    [int] $StaleMs = 3000,

    [string] $OutDir = (Join-Path $PSScriptRoot 'live-reports'),

    [string] $Nsh = 'nsh',

    [switch] $ContinueOnError,

    [switch] $AllowShort,

    [switch] $AllowNonLoopback
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $OutputEncoding

if (-not $IsWindows) {
    throw 'Measure-Live.ps1 只支持 Windows PowerShell 7。'
}

function Read-Samples([string] $Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return @() }
    $rows = @()
    foreach ($line in Get-Content -LiteralPath $Path -Encoding utf8) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        try {
            $rows += ($line | ConvertFrom-Json -Depth 20)
        } catch {
        }
    }
    return $rows
}

function Round-Or-Null([object] $value) {
    if ($null -eq $value) { return $null }
    return [Math]::Round([double]$value, 3)
}

function ConvertFrom-WallMs([object] $value) {
    if ($null -eq $value) { return $null }
    return [DateTimeOffset]::FromUnixTimeMilliseconds([long]$value).ToLocalTime()
}

function Get-MaxPlaybackStallMs {
    param([object[]] $Rows)
    $longestMs = 0.0
    $lastMedia = $null
    $lastWall = $null
    $stallStartWall = $null
    $series = @($Rows | Where-Object { $_.stage -in @('first', 'sample', 'final') })

    foreach ($row in $series) {
        if ($null -eq $row.media -or $null -eq $row.wallMs) { continue }
        $media = [double]$row.media
        $wall = [double]$row.wallMs
        if ($null -eq $lastWall) {
            $lastMedia = $media
            $lastWall = $wall
            continue
        }

        if ($media -le $lastMedia + 0.0005) {
            if ($null -eq $stallStartWall) { $stallStartWall = $lastWall }
            $stallMs = $wall - $stallStartWall
            if ($stallMs -gt $longestMs) { $longestMs = $stallMs }
        } else {
            $stallStartWall = $null
        }

        $lastMedia = $media
        $lastWall = $wall
    }

    return $longestMs
}

$isReplay = $PSCmdlet.ParameterSetName -eq 'Replay'
$replayRows = @()
$replayPath = $null
$redactedUrl = 'replay'

if ($isReplay) {
    $replayPath = [IO.Path]::GetFullPath($ReplaySamples)
    if (-not (Test-Path -LiteralPath $replayPath -PathType Leaf)) {
        throw "samples.jsonl 不存在：$replayPath"
    }
    $replayRows = @(Read-Samples -Path $replayPath)
    if ($replayRows.Count -eq 0) {
        throw "samples.jsonl 没有可解析的样本：$replayPath"
    }
    $startMeta = $replayRows | Where-Object { $_.stage -eq 'start' } | Select-Object -First 1
    if (-not $PSBoundParameters.ContainsKey('Seconds') -and $startMeta -and $null -ne $startMeta.seconds) {
        $Seconds = [int]$startMeta.seconds
    }
    if (-not $PSBoundParameters.ContainsKey('SampleMs') -and $startMeta -and $null -ne $startMeta.sampleMs) {
        $SampleMs = [int]$startMeta.sampleMs
    }
    if (-not $PSBoundParameters.ContainsKey('FirstProgressTimeoutSec') -and $startMeta -and $null -ne $startMeta.firstTimeoutMs) {
        $FirstProgressTimeoutSec = [Math]::Max(5, [int][Math]::Round(([double]$startMeta.firstTimeoutMs) / 1000))
    }
} else {
    try {
        $uri = [Uri]::new($HlsUrl, [UriKind]::Absolute)
    } catch {
        throw "HLS URL 不是绝对地址：$HlsUrl"
    }
    if ($uri.Scheme -notin @('http', 'https')) {
        throw 'HLS URL 必须使用 http 或 https。'
    }
    if ($uri.UserInfo) {
        throw 'HLS URL 不应包含用户名或密码。'
    }
    if (-not $AllowShort -and $Seconds -lt 601) {
        throw '观测时长最小 601 秒；仅启动验证可加 -AllowShort。'
    }
    $loopbackHosts = @('127.0.0.1', 'localhost', '::1', '[::1]')
    if (-not $AllowNonLoopback -and $uri.Host -notin $loopbackHosts) {
        throw "默认只接受本机地址（127.0.0.1、localhost、::1）；确需其他地址请加 -AllowNonLoopback。"
    }
}

if (-not $isReplay) {
    $nshCommand = Get-Command $Nsh -CommandType Application -ErrorAction Stop
    $nshPath = $nshCommand.Source
}

if (-not [IO.Path]::IsPathRooted($OutDir)) {
    $OutDir = Join-Path $PSScriptRoot $OutDir
}
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$runName = if ($isReplay) {
    'replay-{0}-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $PID
} else {
    '{0}-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $PID
}
$runDir = Join-Path $OutDir $runName
New-Item -ItemType Directory -Force -Path $runDir | Out-Null

$summaryPath = Join-Path $runDir 'summary.json'
$textPath = Join-Path $runDir 'summary.txt'
if ($isReplay) {
    $samplesPath = $replayPath
    $logPath = $null
    $shotPrefix = $null
    $screenSourceDir = Split-Path -Parent $replayPath
} else {
    $samplesPath = Join-Path $runDir 'samples.jsonl'
    $logPath = Join-Path $runDir 'nsh-test.log'
    $shotPrefix = Join-Path $runDir 'screen'
    $screenSourceDir = $runDir
    New-Item -ItemType File -Force -Path $samplesPath | Out-Null

    $scheme = $uri.Scheme
    $authority = $uri.Authority
    $path = $uri.AbsolutePath
    $redactedUrl = '{0}://{1}{2}' -f $scheme, $authority, $path
}

$previousEnv = @{}
foreach ($name in @(
    'RLIVE_NSH_LIVE_URL',
    'RLIVE_NSH_LIVE_SECONDS',
    'RLIVE_NSH_LIVE_SAMPLE_MS',
    'RLIVE_NSH_LIVE_FIRST_TIMEOUT_MS',
    'RLIVE_NSH_LIVE_STALE_MS',
    'RLIVE_NSH_LIVE_SHOT_PREFIX',
    'RLIVE_NSH_LIVE_CONTINUE_ON_ERROR',
    'RLIVE_NSH_LIVE_ALLOW_SHORT',
    'NO_COLOR'
)) {
    $previousEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

$sourceStartWall = $null
if ($isReplay) {
    $sourceOpened = $replayRows | Where-Object { $_.stage -eq 'opened' } | Select-Object -First 1
    $sourceFirst = $replayRows | Where-Object { $_.stage -eq 'first' } | Select-Object -First 1
    $sourceFirstSample = $replayRows | Where-Object { $_.stage -eq 'sample' } | Select-Object -First 1
    if ($sourceOpened -and $null -ne $sourceOpened.wallMs) {
        $sourceStartWall = [double]$sourceOpened.wallMs
    } elseif ($sourceFirst -and $null -ne $sourceFirst.wallMs) {
        $sourceStartWall = [double]$sourceFirst.wallMs
    } elseif ($sourceFirstSample -and $null -ne $sourceFirstSample.wallMs) {
        $sourceStartWall = [double]$sourceFirstSample.wallMs
    }
    $startedAt = if ($null -ne $sourceStartWall) {
        ConvertFrom-WallMs $sourceStartWall
    } else {
        [DateTimeOffset]::Now
    }
    Write-Host "回放 samples：$([IO.Path]::GetFileName($replayPath))"
    Write-Host "停走阈值 $StaleMs ms，目标 $Seconds 秒"
    Write-Host "报告目录：$runDir"
    Write-Host ''
} else {
    $startedAt = [DateTimeOffset]::Now
}
$exitCode = if ($isReplay) { 0 } else { 1 }
$firstWall = $null

if (-not $isReplay) {
try {
    $env:RLIVE_NSH_LIVE_URL = $HlsUrl
    $env:RLIVE_NSH_LIVE_SECONDS = "$Seconds"
    $env:RLIVE_NSH_LIVE_SAMPLE_MS = "$SampleMs"
    $env:RLIVE_NSH_LIVE_FIRST_TIMEOUT_MS = "$($FirstProgressTimeoutSec * 1000)"
    $env:RLIVE_NSH_LIVE_STALE_MS = "$StaleMs"
    $env:RLIVE_NSH_LIVE_SHOT_PREFIX = $shotPrefix
    $env:RLIVE_NSH_LIVE_CONTINUE_ON_ERROR = if ($ContinueOnError) { '1' } else { '0' }
    $env:RLIVE_NSH_LIVE_ALLOW_SHORT = if ($AllowShort) { '1' } else { '0' }
    $env:NO_COLOR = '1'

    Push-Location $PSScriptRoot
    try {
        Write-Host "Windows NSH 原生直播观测：$redactedUrl"
        Write-Host "目标 $Seconds 秒，采样 $SampleMs ms，首进度超时 $FirstProgressTimeoutSec 秒"
        Write-Host "报告目录：$runDir"
        Write-Host ''

        & $nshPath test '.live/Measure-Live.test.tsx' --target windows 2>&1 |
            Tee-Object -FilePath $logPath |
            ForEach-Object {
                $line = [string]$_
                if ($line.StartsWith('@@rlive ', [StringComparison]::Ordinal)) {
                    $json = $line.Substring(8)
                    try {
                        $sample = $json | ConvertFrom-Json -Depth 20
                    } catch {
                        Write-Warning "无法解析观测样本：$line"
                        return
                    }
                    Add-Content -LiteralPath $samplesPath -Value $json -Encoding utf8NoBOM
                    switch ([string]$sample.stage) {
                        'timer' {
                            Write-Host ("测试计时器：sleep(300) 实际 {0:N0} ms，clock={1}" -f [double]$sample.sleepMs, $sample.clock)
                        }
                        'start' {
                            Write-Host ("测试启动：clock={0}，目标 {1} 秒，采样 {2} ms，URL={3}" -f $sample.clock, [double]$sample.seconds, [double]$sample.sampleMs, $(if ($sample.hasUrl) { '已设置' } else { '缺失' }))
                        }
                        'opened' {
                            Write-Host ("窗口打开：{0:N0} ms，clock={1}，已播放 {2:N3} 秒" -f [double]$sample.openMs, $sample.clock, [double]$sample.media)
                        }
                        'first' {
                            $firstWall = [double]$sample.wallMs
                            Write-Host ("首进度：自启动 {0:N2} 秒，自组件打开 {1:N2} 秒，事件年龄 {2:N0} ms" -f (([double]$sample.firstProgressMs) / 1000), (([double]$sample.sinceOpenMs) / 1000), [double]$sample.eventAgeMs)
                        }
                        'sample' {
                            if ($null -eq $firstWall) { $firstWall = [double]$sample.wallMs }
                            $elapsed = (([double]$sample.wallMs) - $firstWall) / 1000
                            $rate = if ($null -ne $sample.wallRate) { [double]$sample.wallRate } else { 0.0 }
                            $lag = if ($null -ne $sample.mediaLagSec) { [double]$sample.mediaLagSec } else { 0.0 }
                            $age = if ($null -ne $sample.eventAgeMs) { [double]$sample.eventAgeMs } else { 0.0 }
                            $flags = @()
                            if ($sample.stale) { $flags += 'stale' }
                            if ($sample.frozen) { $flags += 'frozen' }
                            if ($sample.buffering) { $flags += 'buffering' }
                            $suffix = if ($flags.Count -gt 0) { ' ' + ($flags -join ',') } else { '' }
                            Write-Host ("  t+{0,6:N1}s  media={1,9:N3}s  rate={2,4:N2}  lag={3,6:N2}s  age={4,5:N0}ms{5}" -f $elapsed, [double]$sample.media, $rate, $lag, $age, $suffix)
                        }
                        'screenshot' {
                            Write-Host ("截图：{0}" -f $sample.name)
                        }
                        'error' {
                            $message = if ($sample.error) { $sample.error } elseif ($sample.message) { $sample.message } else { '未知错误' }
                            Write-Host ("观测错误：{0}" -f $message) -ForegroundColor Red
                        }
                        'ended' {
                            Write-Host ("播放提前结束：媒体 {0:N3} 秒" -f [double]$sample.media) -ForegroundColor Red
                        }
                        'final' {
                            Write-Host ("完成采样：{0:N0} 个样本，事件最大年龄 {1:N0} ms" -f [int]$sample.sampleCount, [double]$sample.maxEventAgeMs)
                        }
                        'done' {
                            Write-Host ("观测循环结束：{0:N1} 秒" -f (([double]$sample.observedMs) / 1000))
                        }
                    }
                } elseif ($line.Trim()) {
                    Write-Host $line
                }
            }
        $exitCode = $LASTEXITCODE
    } finally {
        Pop-Location
    }
} finally {
    foreach ($name in $previousEnv.Keys) {
        if ($null -eq $previousEnv[$name]) {
            Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue
        } else {
            Set-Item -Path "Env:$name" -Value $previousEnv[$name]
        }
    }
}
}

$rows = if ($isReplay) { $replayRows } else { @(Read-Samples -Path $samplesPath) }
$opened = $rows | Where-Object { $_.stage -eq 'opened' } | Select-Object -First 1
$first = $rows | Where-Object { $_.stage -eq 'first' } | Select-Object -First 1
$final = $rows | Where-Object { $_.stage -eq 'final' } | Select-Object -Last 1
$sampleRows = @($rows | Where-Object { $_.stage -eq 'sample' })
$series = @($rows | Where-Object { $_.stage -eq 'sample' -or $_.stage -eq 'final' })
$lastSeries = $series | Select-Object -Last 1
$errors = @($rows | Where-Object { $_.error } | ForEach-Object { [string]$_.error } | Select-Object -Unique)
$maxPlaybackStallMs = [double](Get-MaxPlaybackStallMs -Rows $rows)
$maxPlaybackStallSeconds = $maxPlaybackStallMs / 1000.0
$playbackStalled = $maxPlaybackStallMs -ge $StaleMs

$observedSeconds = 0.0
$eventObservedSeconds = 0.0
$wallObservedSeconds = 0.0
$mediaAdvancedSeconds = 0.0
$averageMediaRate = $null
$maxMediaLag = $null
$minMediaLag = $null
$maxEventAgeMs = 0.0
$staleSamples = @($sampleRows | Where-Object { $_.stale }).Count
$frozenSamples = @($sampleRows | Where-Object { $_.frozen }).Count
$bufferingSamples = @($sampleRows | Where-Object { $_.buffering }).Count

if ($first -and $lastSeries) {
    $wallObservedSeconds = ([double]$lastSeries.wallMs - [double]$first.wallMs) / 1000
    $eventObservedSeconds = ([double]$lastSeries.eventAt - [double]$first.firstEventAt) / 1000
    $mediaAdvancedSeconds = [double]$lastSeries.media - [double]$first.media
    $observedSeconds = $wallObservedSeconds
    if ($wallObservedSeconds -gt 0) {
        $averageMediaRate = $mediaAdvancedSeconds / $wallObservedSeconds
    }
}

foreach ($row in $series) {
    if ($null -ne $row.mediaLagSec) {
        $lag = [double]$row.mediaLagSec
        if ($null -eq $maxMediaLag -or $lag -gt $maxMediaLag) { $maxMediaLag = $lag }
        if ($null -eq $minMediaLag -or $lag -lt $minMediaLag) { $minMediaLag = $lag }
    }
    if ($null -ne $row.eventAgeMs) {
        $maxEventAgeMs = [Math]::Max($maxEventAgeMs, [double]$row.eventAgeMs)
    }
}

$endedEarly = @($rows | Where-Object { $_.stage -eq 'ended' -or $_.ended -eq $true }).Count -gt 0

$status = 'failed_no_first_progress'
if ($null -eq $first) {
    $status = if ($rows.Count -eq 0 -and $exitCode -ne 0) {
        'failed_runner'
    } elseif ($errors.Count -gt 0) {
        'failed_playback_error'
    } else {
        'failed_no_first_progress'
    }
} elseif ($errors.Count -gt 0) {
    $status = if ($final) { 'completed_with_errors' } else { 'failed_playback_error' }
} elseif ($endedEarly) {
    $status = 'failed_ended'
} elseif ($exitCode -ne 0) {
    $status = 'failed_runner'
} elseif ($playbackStalled) {
    $status = 'failed_playback_stalled'
} elseif ($null -eq $final) {
    $status = 'incomplete'
} elseif ($observedSeconds + 1.0 -lt $Seconds) {
    $status = 'incomplete'
} else {
    $status = 'completed'
}

$screenshots = @()
if (Test-Path -LiteralPath $screenSourceDir) {
    $screenshots = @(Get-ChildItem -LiteralPath $screenSourceDir -Filter 'screen-*.png' | Sort-Object Name | ForEach-Object { $_.Name })
}
$finishedAt = if ($isReplay -and $lastSeries -and $null -ne $lastSeries.wallMs) {
    ConvertFrom-WallMs ([double]$lastSeries.wallMs)
} else {
    [DateTimeOffset]::Now
}

$summary = [ordered]@{
    status = $status
    mode = if ($isReplay) { 'replay' } else { 'live' }
    runner = if ($isReplay) { 'replay samples.jsonl' } else { 'nsh test --target windows' }
    replaySource = if ($isReplay) { [IO.Path]::GetFileName($replayPath) } else { $null }
    clock = if ($opened -and $opened.clock) { [string]$opened.clock } else { 'unknown' }
    url = $redactedUrl
    secondsRequested = $Seconds
    sampleIntervalMs = $SampleMs
    firstProgressTimeoutMs = $FirstProgressTimeoutSec * 1000
    staleThresholdMs = $StaleMs
    startedAt = $startedAt.ToString('o')
    finishedAt = $finishedAt.ToString('o')
    wallDurationSeconds = Round-Or-Null (($finishedAt - $startedAt).TotalSeconds)
    openMs = if ($opened) { Round-Or-Null $opened.openMs } else { $null }
    firstProgressMs = if ($first) { Round-Or-Null $first.firstProgressMs } else { $null }
    firstProgressSinceOpenMs = if ($first) { Round-Or-Null $first.sinceOpenMs } else { $null }
    samples = $sampleRows.Count
    observedWallSeconds = Round-Or-Null $wallObservedSeconds
    mediaAdvancedSeconds = Round-Or-Null $mediaAdvancedSeconds
    observedEventSeconds = Round-Or-Null $eventObservedSeconds
    averageMediaRate = Round-Or-Null $averageMediaRate
    maxMediaLagSeconds = Round-Or-Null $maxMediaLag
    minMediaLagSeconds = Round-Or-Null $minMediaLag
    maxEventAgeMs = Round-Or-Null $maxEventAgeMs
    staleSamples = $staleSamples
    frozenSamples = $frozenSamples
    bufferingSamples = $bufferingSamples
    maxPlaybackStallSeconds = Round-Or-Null $maxPlaybackStallSeconds
    ended = [bool]$endedEarly
    errors = $errors
    runnerExitCode = $exitCode
    reportDir = $runName
    samplesFile = if ($isReplay) { [IO.Path]::GetFileName($replayPath) } else { 'samples.jsonl' }
    logFile = if ($isReplay) { $null } else { 'nsh-test.log' }
    screenshots = $screenshots
}

$summary | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $summaryPath -Encoding utf8NoBOM

$lines = @(
    "状态: $status",
    "模式: $(if ($isReplay) { 'replay' } else { 'live' })",
    "URL: $redactedUrl",
    "请求时长: $Seconds 秒",
    "实际观测: $([Math]::Round($wallObservedSeconds, 1)) 秒",
    "媒体推进: $([Math]::Round($mediaAdvancedSeconds, 1)) 秒",
    "平均媒体速率: $(if ($null -ne $averageMediaRate) { [Math]::Round($averageMediaRate, 3) } else { 'n/a' })",
    "首进度: $(if ($first) { [Math]::Round(([double]$first.firstProgressMs) / 1000, 2) } else { 'n/a' }) 秒（自测试启动）",
    "首进度: $(if ($first) { [Math]::Round(([double]$first.sinceOpenMs) / 1000, 2) } else { 'n/a' }) 秒（自组件打开）",
    "最大播放停走: $([Math]::Round($maxPlaybackStallSeconds, 3)) 秒（阈值 $([Math]::Round($StaleMs / 1000.0, 3)) 秒）",
    "最大相对媒体滞后: $(if ($null -ne $maxMediaLag) { [Math]::Round($maxMediaLag, 3) } else { 'n/a' }) 秒",
    "事件最大年龄: $([Math]::Round($maxEventAgeMs, 0)) ms",
    "样本: $($sampleRows.Count)，stale: $staleSamples，frozen: $frozenSamples，buffering: $bufferingSamples",
    "错误: $(if ($errors.Count -gt 0) { $errors -join ' | ' } else { '无' })",
    "截图: $(if ($screenshots.Count -gt 0) { $screenshots -join ', ' } else { '无' })",
    "报告: $runName"
)
$lines | Set-Content -LiteralPath $textPath -Encoding utf8NoBOM

Write-Host ''
Write-Host "观测状态：$status"
Write-Host "最大播放停走：$([Math]::Round($maxPlaybackStallSeconds, 3)) 秒（阈值 $([Math]::Round($StaleMs / 1000.0, 3)) 秒）"
Write-Host "报告目录：$runDir"
Write-Host "  samples.jsonl  summary.json  summary.txt  nsh-test.log  screen-*.png"

if ($status -ne 'completed') {
    exit 1
}
exit 0
