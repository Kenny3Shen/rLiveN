#Requires -Version 7.0

$LiveObservationSampleIntervalSeconds = 1.0
$LiveObservationMaxSampleGapSeconds = 3.0
$LiveObservationMaxPauseSeconds = 8.0
$LiveObservationMaxFirstValidDelaySeconds = 10.0
$LiveObservationMinClockRate = 0.9
$LiveObservationMaxClockRate = 1.1

function Get-LiveObservationSafeRoomId {
    param(
        [string] $SiteId,
        [string] $RoomId
    )

    if ([string]::IsNullOrWhiteSpace($RoomId)) { return $null }
    $value = $RoomId.Trim()
    if ($value -match '^\d{1,32}$') { return $value }
    $pattern = switch ($SiteId) {
        'twitch' { '^[A-Za-z0-9_]{1,64}$' }
        'youtube' { '^[A-Za-z0-9_-]{1,64}$' }
        default { $null }
    }
    if ($pattern -and $value -match $pattern) { return $value }
    return $null
}

function New-LiveObservationSample($MediaSeconds, [string] $State) {
    return [pscustomobject]@{
        media_seconds = $MediaSeconds
        state = $State
    }
}

function Test-LiveObservationErrorControl($Root) {
    foreach ($id in @('live-player-error', 'live-room-error')) {
        $condition = [Windows.Automation.PropertyCondition]::new(
            [Windows.Automation.AutomationElement]::AutomationIdProperty,
            $id)
        if ($null -ne $Root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)) {
            return $true
        }
    }
    return $false
}

function Get-LiveObservationSample {
    param([System.Diagnostics.Process] $App, [switch] $IncludeVideoBounds)

    if ($null -eq $App) { return New-LiveObservationSample $null 'uia_error' }
    for ($attempt = 0; $attempt -lt 2; $attempt++) {
        try {
            $App.Refresh()
            if ($App.HasExited) { return New-LiveObservationSample $null 'app_exited' }
            $handle = [IntPtr]$App.MainWindowHandle
            if ($handle -eq [IntPtr]::Zero) { return New-LiveObservationSample $null 'missing' }

            $root = [Windows.Automation.AutomationElement]::FromHandle($handle)
            if (Test-LiveObservationErrorControl $root) {
                return New-LiveObservationSample $null 'player_error'
            }
            $condition = [Windows.Automation.PropertyCondition]::new(
                [Windows.Automation.AutomationElement]::AutomationIdProperty,
                'live-native-video')
            $video = $root.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
            if ($null -eq $video) {
                return New-LiveObservationSample $null 'missing'
            }

            $match = [regex]::Match(
                [string]$video.Current.Name,
                '^直播播放器[，,]\s*播放位置\s*(\d+)\s*秒\s*$')
            $result = if ($match.Success) {
                New-LiveObservationSample ([int]$match.Groups[1].Value) 'playing'
            } else {
                New-LiveObservationSample $null 'waiting'
            }
            if ($IncludeVideoBounds) {
                $bounds = try { $video.Current.BoundingRectangle } catch { $null }
                $result | Add-Member -NotePropertyName video_bounds -NotePropertyValue $bounds
            }
            return $result
        } catch {
            if ($App.HasExited) { return New-LiveObservationSample $null 'app_exited' }
            if ($attempt -eq 0) { Start-Sleep -Milliseconds 120 }
        }
    }
    return New-LiveObservationSample $null 'uia_error'
}

function Add-LiveObservationFailure {
    param(
        $Failures,
        [bool] $Passed,
        [string] $Message
    )
    if (!$Passed) { $Failures.Add($Message) }
}

function Get-LiveObservationRounded($Value, [int] $Digits) {
    if ($null -eq $Value) { return $null }
    return [Math]::Round([double]$Value, $Digits)
}

function Get-LiveVideoEvidence([object[]] $Rows) {
    $sampleCount = 0
    $validCount = 0
    $comparableCount = 0
    $changedCount = 0
    $previousValid = $false
    $statusCounts = [ordered]@{}
    foreach ($row in $Rows) {
        $frame = $row.PSObject.Properties['video_frame']?.Value
        if ($null -eq $frame) {
            $previousValid = $false
            continue
        }
        $sampleCount++
        $status = [string]$frame.status
        if ($statusCounts.Contains($status)) { $statusCounts[$status]++ }
        else { $statusCounts[$status] = 1 }

        $valid = $frame.valid -and $row.state -eq 'playing' -and $null -ne $row.media_seconds
        if ($valid) {
            $validCount++
            if ($previousValid -and $frame.comparable -and $frame.change_known) {
                $comparableCount++
                if ($frame.changed) { $changedCount++ }
            }
        }
        $previousValid = $valid
    }

    $status = if ($sampleCount -eq 0) { 'not_observed' }
        elseif ($comparableCount -eq 0) { 'not_comparable' }
        elseif ($changedCount -eq 0) { 'change_not_detected' }
        else { 'change_detected' }
    return [pscustomobject][ordered]@{
        status = $status
        sample_count = $sampleCount
        valid_playback_samples = $validCount
        comparable_playback_pairs = $comparableCount
        changed_playback_pairs = $changedCount
        sample_status_counts = $statusCounts
    }
}

function New-LiveObservationSummary {
    param(
        [object[]] $Samples,
        [long] $RequestedSeconds,
        [double] $ObservedSeconds,
        [string] $SiteId,
        [string] $SafeRoomId,
        [string] $FailureMessage
    )

    $rows = @($Samples)
    $failures = [System.Collections.Generic.List[string]]::new()
    if ($FailureMessage) { $failures.Add($FailureMessage) }
    $stateCounts = [ordered]@{
        playing = 0
        waiting = 0
        missing = 0
        uia_error = 0
        player_error = 0
        app_exited = 0
    }

    $firstValid = $null
    $lastValid = $null
    $firstValidIndex = -1
    $validCount = 0
    $missingAfterFirstValid = 0
    $maxGap = 0.0
    $badGapCount = 0
    $regressionCount = 0
    $maxRegression = 0.0
    $firstRegressionAt = $null
    $longestPause = 0.0
    $pauseStart = $null
    $pauseLast = $null
    $pauseMedia = $null
    $pauseFirstIndex = -1
    $pauseLastIndex = -1
    $longestPauseFirstIndex = -1
    $longestPauseLastIndex = -1
    $longestNonPlaying = 0.0
    $nonPlayingStart = $null
    $nonPlayingLast = $null
    $previousValid = $null

    for ($i = 0; $i -lt $rows.Count; $i++) {
        $row = $rows[$i]
        $state = [string]$row.state
        if ($stateCounts.Contains($state)) { $stateCounts[$state]++ }

        if ($null -ne $row.gap_seconds) {
            $gap = [double]$row.gap_seconds
            if ($gap -gt $maxGap) { $maxGap = $gap }
            if ($gap -gt $LiveObservationMaxSampleGapSeconds) { $badGapCount++ }
        }

        if ($null -ne $row.media_seconds) {
            $validCount++
            if ($null -eq $firstValid) {
                $firstValid = $row
                $firstValidIndex = $i
            }
            $lastValid = $row
            if ($null -ne $previousValid) {
                $delta = [int]$row.media_seconds - [int]$previousValid.media_seconds
                if ($delta -lt 0) {
                    $regressionCount++
                    if ($null -eq $firstRegressionAt) { $firstRegressionAt = [double]$row.t_seconds }
                    if (-$delta -gt $maxRegression) { $maxRegression = [double](-$delta) }
                }
            }
            $previousValid = $row
        } elseif ($firstValidIndex -ge 0 -and $state -eq 'missing') {
            $missingAfterFirstValid++
        }

        if ($null -eq $row.media_seconds) {
            if ($null -ne $pauseStart) {
                $duration = [double]$pauseLast - [double]$pauseStart
                if ($duration -gt $longestPause) {
                    $longestPause = $duration
                    $longestPauseFirstIndex = $pauseFirstIndex
                    $longestPauseLastIndex = $pauseLastIndex
                }
            }
            $pauseStart = $null
            $pauseLast = $null
            $pauseMedia = $null
            $pauseFirstIndex = -1
            $pauseLastIndex = -1
        } else {
            $media = [int]$row.media_seconds
            if ($null -ne $pauseStart -and $media -eq $pauseMedia) {
                $pauseLast = [double]$row.t_seconds
                $pauseLastIndex = $i
            } else {
                if ($null -ne $pauseStart) {
                    $duration = [double]$pauseLast - [double]$pauseStart
                    if ($duration -gt $longestPause) {
                        $longestPause = $duration
                        $longestPauseFirstIndex = $pauseFirstIndex
                        $longestPauseLastIndex = $pauseLastIndex
                    }
                }
                $pauseStart = [double]$row.t_seconds
                $pauseLast = [double]$row.t_seconds
                $pauseMedia = $media
                $pauseFirstIndex = $i
                $pauseLastIndex = $i
            }
        }

        if ($state -ne 'playing') {
            if ($null -eq $nonPlayingStart) { $nonPlayingStart = [double]$row.t_seconds }
            $nonPlayingLast = [double]$row.t_seconds
        } elseif ($null -ne $nonPlayingStart) {
            $duration = $nonPlayingLast - $nonPlayingStart
            if ($duration -gt $longestNonPlaying) { $longestNonPlaying = $duration }
            $nonPlayingStart = $null
            $nonPlayingLast = $null
        }

    }

    if ($null -ne $pauseStart) {
        $duration = [double]$pauseLast - [double]$pauseStart
        if ($duration -gt $longestPause) {
            $longestPause = $duration
            $longestPauseFirstIndex = $pauseFirstIndex
            $longestPauseLastIndex = $pauseLastIndex
        }
    }
    if ($null -ne $nonPlayingStart) {
        $duration = $nonPlayingLast - $nonPlayingStart
        if ($duration -gt $longestNonPlaying) { $longestNonPlaying = $duration }
    }

    $longestPauseRange = $null
    if ($longestPauseFirstIndex -ge 0 -and $longestPauseLastIndex -gt $longestPauseFirstIndex) {
        $rangeRows = @($rows[$longestPauseFirstIndex..$longestPauseLastIndex])
        $statusCounts = [ordered]@{}
        $hasFrameSamples = $false
        foreach ($rangeRow in $rangeRows) {
            if ($null -ne $rangeRow.PSObject.Properties['video_frame']) {
                $hasFrameSamples = $true
                $frameStatus = [string]$rangeRow.video_frame.status
                if ($statusCounts.Contains($frameStatus)) {
                    $statusCounts[$frameStatus]++
                } else {
                    $statusCounts[$frameStatus] = 1
                }
            }
        }
        $longestPauseRange = [ordered]@{
            seconds = [Math]::Round($longestPause, 3)
            first_seq = $rangeRows[0].seq
            last_seq = $rangeRows[-1].seq
            start_t_seconds = [double]$rangeRows[0].t_seconds
            end_t_seconds = [double]$rangeRows[-1].t_seconds
            sample_count = $rangeRows.Count
        }
        if ($hasFrameSamples) {
            $longestPauseRange.video_frame_status_counts = $statusCounts
        }
    }

    $firstValidDelay = $null
    $firstMedia = $null
    $lastMedia = $null
    $validSpan = $null
    $mediaAdvance = $null
    $clockRate = $null
    if ($null -ne $firstValid) {
        $firstValidDelay = [double]$firstValid.t_seconds
        $firstMedia = [int]$firstValid.media_seconds
        $lastMedia = [int]$lastValid.media_seconds
        $validSpan = [double]$lastValid.t_seconds - [double]$firstValid.t_seconds
        $mediaAdvance = [double]$lastValid.media_seconds - [double]$firstValid.media_seconds
        if ($validSpan -gt 0) { $clockRate = $mediaAdvance / $validSpan }
    }

    $minimumAdvance = [Math]::Max(
        0.0,
        ([double]$RequestedSeconds * 0.9) - $LiveObservationMaxPauseSeconds)
    $coverageOk = $ObservedSeconds -ge [double]$RequestedSeconds
    $firstValidOk = $null -ne $firstValidDelay -and
        $firstValidDelay -le $LiveObservationMaxFirstValidDelaySeconds
    $clockRateOk = $null -ne $clockRate -and
        $clockRate -ge $LiveObservationMinClockRate -and
        $clockRate -le $LiveObservationMaxClockRate
    $absoluteAdvanceOk = $null -ne $mediaAdvance -and
        $mediaAdvance -gt 0 -and
        $mediaAdvance -ge $minimumAdvance
    $gapOk = $badGapCount -eq 0
    $regressionOk = $regressionCount -eq 0
    $pauseOk = $longestPause -le $LiveObservationMaxPauseSeconds
    $nonPlayingOk = $longestNonPlaying -le $LiveObservationMaxPauseSeconds
    $missingOk = $missingAfterFirstValid -eq 0
    $uiaOk = $stateCounts.uia_error -eq 0
    $playerErrorOk = $stateCounts.player_error -eq 0
    $appExitOk = $stateCounts.app_exited -eq 0

    if ($rows.Count -eq 0) { $failures.Add('未采集到任何样本') }
    Add-LiveObservationFailure $failures $coverageOk (
        "实际观测 $([Math]::Round($ObservedSeconds, 1)) 秒，少于请求的 $RequestedSeconds 秒")
    if ($null -eq $firstValid) {
        $failures.Add('没有读到直播播放器媒体位置')
    } else {
        Add-LiveObservationFailure $failures $firstValidOk (
            "首个可用样本出现于 $([Math]::Round($firstValidDelay, 1)) 秒，超过 $LiveObservationMaxFirstValidDelaySeconds 秒")
        Add-LiveObservationFailure $failures ($validCount -ge 2) '可用媒体位置样本少于 2 个，无法计算推进'
        $clockRateMessage = if ($null -eq $clockRate) {
            '无法计算时钟速率'
        } else {
            "时钟速率 $([Math]::Round($clockRate, 3)) 不在 $LiveObservationMinClockRate 到 $LiveObservationMaxClockRate 之间"
        }
        Add-LiveObservationFailure $failures $clockRateOk $clockRateMessage
        Add-LiveObservationFailure $failures $absoluteAdvanceOk (
            "媒体绝对推进不足：$([Math]::Round([double]$mediaAdvance, 1)) 秒，至少需要 $([Math]::Round($minimumAdvance, 1)) 秒")
    }
    Add-LiveObservationFailure $failures $gapOk (
        "采样间隔过大：最大 $([Math]::Round($maxGap, 1)) 秒，超过 $LiveObservationMaxSampleGapSeconds 秒")
    Add-LiveObservationFailure $failures $regressionOk (
        "媒体位置倒退 $regressionCount 次，最大 $([Math]::Round($maxRegression, 1)) 秒")
    Add-LiveObservationFailure $failures $pauseOk (
        "媒体位置长停顿 $([Math]::Round($longestPause, 1)) 秒，超过 $LiveObservationMaxPauseSeconds 秒")
    Add-LiveObservationFailure $failures $nonPlayingOk (
        "播放器非播放状态持续 $([Math]::Round($longestNonPlaying, 1)) 秒，超过 $LiveObservationMaxPauseSeconds 秒")
    Add-LiveObservationFailure $failures $missingOk "播放开始后出现 $missingAfterFirstValid 个缺样"
    Add-LiveObservationFailure $failures $uiaOk "采样出现 $($stateCounts.uia_error) 个 UIA 异常"
    Add-LiveObservationFailure $failures $playerErrorOk "采样出现 $($stateCounts.player_error) 个播放器错误"
    Add-LiveObservationFailure $failures $appExitOk '应用在观测期间退出'

    $status = 'passed'
    if ($failures.Count -gt 0) { $status = 'failed' }
    $summary = [ordered]@{
        status = $status
        site = $SiteId
    }
    if ($SafeRoomId) { $summary.room_id = $SafeRoomId }
    $summary.requested_seconds = [double]$RequestedSeconds
    $summary.observed_seconds = [Math]::Round($ObservedSeconds, 3)
    $summary.sample_interval_seconds = $LiveObservationSampleIntervalSeconds
    $summary.sample_count = $rows.Count
    $summary.state_counts = $stateCounts
    $summary.missing_after_first_valid = $missingAfterFirstValid
    $summary.first_valid_delay_seconds = Get-LiveObservationRounded $firstValidDelay 3
    $summary.first_media_seconds = $firstMedia
    $summary.last_media_seconds = $lastMedia
    $summary.valid_span_seconds = Get-LiveObservationRounded $validSpan 3
    $summary.media_advance_seconds = Get-LiveObservationRounded $mediaAdvance 3
    $summary.minimum_media_advance_seconds = [Math]::Round($minimumAdvance, 3)
    $summary.clock_rate = Get-LiveObservationRounded $clockRate 4
    $summary.max_sample_gap_seconds = [Math]::Round($maxGap, 3)
    $summary.unacceptable_gap_count = $badGapCount
    $summary.regression_count = $regressionCount
    $summary.max_regression_seconds = [Math]::Round($maxRegression, 3)
    $summary.first_regression_at_seconds = Get-LiveObservationRounded $firstRegressionAt 3
    $summary.longest_same_media_seconds = [Math]::Round($longestPause, 3)
    $summary.longest_same_media_range = $longestPauseRange
    $summary.longest_non_playing_seconds = [Math]::Round($longestNonPlaying, 3)
    $summary.video_evidence = Get-LiveVideoEvidence -Rows $rows
    $summary.checks = [ordered]@{
        coverage = $coverageOk
        first_valid = $firstValidOk
        clock_rate = $clockRateOk
        absolute_advance = $absoluteAdvanceOk
        sample_gap = $gapOk
        regression = $regressionOk
        pause = $pauseOk
        non_playing = $nonPlayingOk
        missing_after_first_valid = $missingOk
        uia_errors = $uiaOk
        player_errors = $playerErrorOk
        app_exit = $appExitOk
    }
    $summary.failures = @($failures)
    return [pscustomobject]$summary
}

function Invoke-LiveObservation {
    param(
        [System.Diagnostics.Process] $App,
        [long] $RequestedSeconds,
        [string] $EvidenceDir,
        [string] $SiteId,
        [string] $SiteLabel,
        [string] $RoomId,
        [scriptblock] $OnMidpoint,
        [switch] $ObserveVideoFrames
    )

    if ($RequestedSeconds -le 0) { throw '长播观测时长必须为正数' }
    if ([string]::IsNullOrWhiteSpace($EvidenceDir)) { throw '长播观测需要证据目录' }
    $evidence = [IO.Path]::GetFullPath($EvidenceDir)
    if (Test-Path -LiteralPath $evidence) { throw "证据路径已存在，拒绝覆盖：$evidence" }
    $safeRoomId = Get-LiveObservationSafeRoomId -SiteId $SiteId -RoomId $RoomId
    New-Item -ItemType Directory -Path $evidence -Force | Out-Null
    $samplesPath = Join-Path $evidence 'samples.jsonl'
    $summaryPath = Join-Path $evidence 'summary.json'

    $utf8 = [Text.UTF8Encoding]::new($false)
    $writer = [IO.StreamWriter]::new($samplesPath, $false, $utf8)
    $writer.AutoFlush = $true
    $samples = [System.Collections.Generic.List[object]]::new()
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $failure = $null
    $deadline = [double]$RequestedSeconds
    $lastSample = $null
    $display = $null
    $midpointSent = $false
    try {
        if ($ObserveVideoFrames) {
            . (Join-Path $PSScriptRoot 'VideoFrameObservation.ps1')
            $frameState = @{}
        }
        if ($OnMidpoint -or $ObserveVideoFrames) {
            . (Join-Path $PSScriptRoot 'DisplayObservation.ps1')
            $display = Start-LiveDisplayObservation
        }
        while ($true) {
            $sampleStarted = $watch.Elapsed.TotalSeconds
            $sample = Get-LiveObservationSample -App $App -IncludeVideoBounds:$ObserveVideoFrames
            $at = $watch.Elapsed.TotalSeconds
            $gap = $null
            if ($null -ne $lastSample) {
                $gap = [Math]::Round($at - [double]$lastSample.t_seconds, 3)
            }
            $mediaDelta = $null
            if ($null -ne $sample.media_seconds -and
                $null -ne $lastSample -and
                $null -ne $lastSample.media_seconds) {
                $mediaDelta = [int]$sample.media_seconds - [int]$lastSample.media_seconds
            }
            $record = [pscustomobject][ordered]@{
                seq = $samples.Count + 1
                utc = [DateTimeOffset]::UtcNow.ToString('o')
                process_id = $App.Id
                t_seconds = [Math]::Round($at, 3)
                media_seconds = $sample.media_seconds
                state = $sample.state
                gap_seconds = $gap
                media_delta_seconds = $mediaDelta
            }
            if ($null -ne $display) {
                $record | Add-Member -NotePropertyName display_state -NotePropertyValue $display.State
                $record | Add-Member -NotePropertyName display_transitions -NotePropertyValue @($display.DrainTransitions())
                if ($OnMidpoint -and !$midpointSent -and $at -ge $deadline / 2 -and $sample.state -ne 'app_exited') {
                    $record | Add-Member -NotePropertyName wake_requested_utc -NotePropertyValue ([DateTimeOffset]::UtcNow.ToString('o'))
                    & $OnMidpoint
                    $midpointSent = $true
                }
            }
            if ($ObserveVideoFrames) {
                $frame = Get-LiveVideoFrameSample -App $App -Bounds $sample.video_bounds -State $frameState
                $record | Add-Member -NotePropertyName video_frame -NotePropertyValue $frame
                $record | Add-Member -NotePropertyName frame_read_seconds -NotePropertyValue ([Math]::Round($watch.Elapsed.TotalSeconds - $at, 3))
            }
            $samples.Add($record)
            $writer.WriteLine(($record | ConvertTo-Json -Compress -Depth 5))
            $lastSample = $record
            if ($sample.state -eq 'app_exited') { break }
            $now = $watch.Elapsed.TotalSeconds
            if ($now -ge $deadline) { break }
            $sleepSeconds = [Math]::Min(
                [Math]::Max(0.05, $LiveObservationSampleIntervalSeconds - ($now - $sampleStarted)),
                $deadline - $now)
            if ($sleepSeconds -gt 0.02) {
                Start-Sleep -Milliseconds ([int][Math]::Round($sleepSeconds * 1000))
            }
        }
    } catch {
        $failure = $_
    } finally {
        $watch.Stop()
        if ($null -ne $display) { $display.Dispose() }
        $observedSeconds = $watch.Elapsed.TotalSeconds
        try { $writer.Dispose() } catch {}
        $failureMessage = $null
        if ($failure) { $failureMessage = '观测过程异常中断' }
        try {
            $summary = New-LiveObservationSummary `
                -Samples $samples.ToArray() `
                -RequestedSeconds $RequestedSeconds `
                -ObservedSeconds $observedSeconds `
                -SiteId $SiteId `
                -SafeRoomId $safeRoomId `
                -FailureMessage $failureMessage
        } catch {
            $summary = [ordered]@{
                status = 'failed'
                site = $SiteId
                requested_seconds = [double]$RequestedSeconds
                observed_seconds = [Math]::Round($observedSeconds, 3)
                sample_count = $samples.Count
                failures = @('生成观测摘要失败')
            }
            if ($safeRoomId) { $summary.room_id = $safeRoomId }
            $summary = [pscustomobject]$summary
        }
        [IO.File]::WriteAllText($summaryPath, ($summary | ConvertTo-Json -Depth 10) + "`n", $utf8)
    }

    if ($failure) {
        throw "长播观测异常中断，证据已写入 $summaryPath"
    }
    if ($summary.status -ne 'passed') {
        $reason = '未满足长播验收条件'
        if ($summary.failures.Count -gt 0) { $reason = [string]$summary.failures[0] }
        throw "长播验收失败：$reason。证据：$summaryPath"
    }

    $rateText = '无'
    if ($null -ne $summary.clock_rate) { $rateText = '{0:N3}' -f [double]$summary.clock_rate }
    Write-Output (
        "${SiteLabel}：媒体时钟验收通过 {0} 秒；媒体推进 {1:N1} 秒，时钟速率 {2}，最长同值停顿 {3:N1} 秒，最大采样间隔 {4:N1} 秒。证据：{5}" -f
        $summary.observed_seconds,
        $summary.media_advance_seconds,
        $rateText,
        $summary.longest_same_media_seconds,
        $summary.max_sample_gap_seconds,
        $summaryPath
    )
    if ($ObserveVideoFrames) {
        $video = $summary.video_evidence
        $videoStatus = switch ($video.status) {
            'change_detected' { '观测到画面变化' }
            'change_not_detected' { '未检出画面变化，不代表冻结' }
            'not_comparable' { '没有可比较的画面样本' }
            default { '未采集画面' }
        }
        Write-Output "${SiteLabel}：$videoStatus（可比较 $($video.comparable_playback_pairs) 对，变化 $($video.changed_playback_pairs) 对）。"
    }
}
