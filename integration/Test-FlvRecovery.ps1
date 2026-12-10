#Requires -Version 7.0

[CmdletBinding()]
param(
    [string] $Ffmpeg = $env:RLIVE_FFMPEG_PATH,
    [string] $Python = 'python',
    [string] $Nsh = 'nsh',
    [string] $Cargo = 'cargo',

    [ValidateRange(20, 180)]
    [int] $Seconds = 55,

    [ValidateRange(250, 2000)]
    [int] $SampleMs = 250,

    [string] $OutDir,
    [string] $CargoTargetDir,
    [switch] $SkipBuild
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

if (-not $IsWindows) {
    throw 'Test-FlvRecovery.ps1 只支持 Windows 实机上的 PowerShell 7。'
}

$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$integrationDir = $PSScriptRoot
$manifestPath = Join-Path $repoRoot 'crates/rlive-stream-proxy/Cargo.toml'
$fixturePath = Join-Path $integrationDir 'flv_recovery_fixture.py'
$measurePath = Join-Path $integrationDir 'media-probe/Measure-Live.ps1'

if (-not $OutDir) {
    $OutDir = Join-Path $integrationDir ('.generated/flv-recovery/' + [guid]::NewGuid().ToString('N'))
}
$OutDir = [System.IO.Path]::GetFullPath($OutDir)
New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

$sampleA = Join-Path $OutDir 'source-a.flv'
$sampleB = Join-Path $OutDir 'source-b.flv'
$sourceLog = Join-Path $OutDir 'source.jsonl'
$hlsLog = Join-Path $OutDir 'hls.jsonl'
$driverLog = Join-Path $OutDir 'driver.jsonl'
$manifestProbeLog = Join-Path $OutDir 'manifest-probe.jsonl'
$sourceReady = Join-Path $OutDir 'source-ready.json'
$driverReady = Join-Path $OutDir 'driver-ready.json'
$proxyReady = Join-Path $OutDir 'proxy-ready.json'
$controlDir = Join-Path $OutDir 'control'
$cutFile = Join-Path $controlDir 'cut.ready'
$closeFile = Join-Path $OutDir 'close.ready'
$measureOut = Join-Path $OutDir 'measure'
$sourceOut = Join-Path $OutDir 'source.out.log'
$sourceErr = Join-Path $OutDir 'source.err.log'
$proxyOut = Join-Path $OutDir 'proxy.out.log'
$proxyErr = Join-Path $OutDir 'proxy.err.log'
$driverOut = Join-Path $OutDir 'driver.out.log'
$driverErr = Join-Path $OutDir 'driver.err.log'
$measureOutLog = Join-Path $OutDir 'measure.stdout.log'
$measureErrLog = Join-Path $OutDir 'measure.stderr.log'
$summaryPath = Join-Path $OutDir 'summary.json'

New-Item -ItemType Directory -Path $controlDir, $measureOut -Force | Out-Null

function Resolve-Executable([string] $Value, [string] $Label) {
    if ([string]::IsNullOrWhiteSpace($Value)) {
        throw "未指定 $Label。"
    }
    if (Test-Path -LiteralPath $Value -PathType Leaf) {
        return [System.IO.Path]::GetFullPath($Value)
    }
    $command = Get-Command $Value -CommandType Application -ErrorAction SilentlyContinue
    if ($command) {
        return $command.Source
    }
    throw "找不到 $Label：$Value"
}

function Quote-NativeArgument([string] $Value) {
    if ($Value -notmatch '[\s"]') {
        return $Value
    }
    $escaped = [regex]::Replace($Value, '(\\*)"', '$1$1\"')
    $escaped = [regex]::Replace($escaped, '(\\+)$', '$1$1')
    return '"' + $escaped + '"'
}

function Start-LoggedProcess(
    [string] $FilePath,
    [string[]] $Arguments,
    [string] $StdOut,
    [string] $StdErr
) {
    $parameters = @{
        FilePath = $FilePath
        PassThru = $true
        RedirectStandardOutput = $StdOut
        RedirectStandardError = $StdErr
        WindowStyle = 'Hidden'
    }
    if ($Arguments.Count -gt 0) {
        $parameters.ArgumentList = (
            $Arguments | ForEach-Object { Quote-NativeArgument $_ }
        ) -join ' '
    }
    return Start-Process @parameters
}

function Stop-ProcessTree([System.Diagnostics.Process] $Process) {
    if ($null -eq $Process) {
        return
    }
    try {
        if (-not $Process.HasExited) {
            & taskkill.exe /PID $Process.Id /T /F *> $null
            $null = $Process.WaitForExit(5000)
        }
    } catch {
    }
}

function Read-JsonLines([string] $Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        return @()
    }
    $rows = @()
    foreach ($line in Get-Content -LiteralPath $Path -Encoding utf8) {
        if ([string]::IsNullOrWhiteSpace($line)) {
            continue
        }
        try {
            $rows += ($line | ConvertFrom-Json -Depth 20)
        } catch {
        }
    }
    return $rows
}

function Read-TextOrEmpty([string] $Path) {
    if ([string]::IsNullOrWhiteSpace($Path) -or -not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        return ''
    }
    $value = Get-Content -LiteralPath $Path -Raw -ErrorAction SilentlyContinue
    return [string] $value
}

function Wait-JsonFile(
    [string] $Path,
    [System.Diagnostics.Process] $Process,
    [string] $StdErr,
    [string] $Label,
    [int] $TimeoutSeconds = 40
) {
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        if ($Process.HasExited) {
            $detail = [string] (Read-TextOrEmpty $StdErr)
            throw "$Label 提前退出（$($Process.ExitCode)）。$detail"
        }
        if (Test-Path -LiteralPath $Path -PathType Leaf) {
            try {
                $value = Get-Content -LiteralPath $Path -Raw -Encoding utf8 | ConvertFrom-Json -Depth 20
                if ($null -ne $value) {
                    return $value
                }
            } catch {
            }
        }
        Start-Sleep -Milliseconds 100
    }
    throw "等待 $Label 超时：$Path"
}

function Get-ManifestInfo([string] $Url, [string] $ProbePath) {
    $probe = [ordered]@{
        atMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        ok = $false
        status = $null
        contentType = $null
        bytes = 0
        contentDotNetType = $null
        sequence = -1
        segmentCount = 0
        endList = $false
        firstSegment = $null
        lastSegment = $null
        error = $null
    }
    try {
        $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 4
        $probe.status = [int] $response.StatusCode
        $contentType = $response.Headers['Content-Type'] | Select-Object -First 1
        $probe.contentType = [string] $contentType
        $content = $response.Content
        if ($null -eq $content) {
            $probe.contentDotNetType = 'null'
            $body = ''
        } elseif ($content -is [byte[]]) {
            $probe.contentDotNetType = $content.GetType().FullName
            $probe.bytes = $content.Length
            $body = [System.Text.Encoding]::UTF8.GetString($content)
        } else {
            $probe.contentDotNetType = $content.GetType().FullName
            $body = [string] $content
            $probe.bytes = [System.Text.Encoding]::UTF8.GetByteCount($body)
        }
        $sequenceMatch = [regex]::Match($body, '(?m)^#EXT-X-MEDIA-SEQUENCE:(\d+)\s*$')
        $segments = @(
            $body -split '\r?\n' |
                ForEach-Object { $_.Trim() } |
                Where-Object { $_ -and -not $_.StartsWith('#') }
        )
        $probe.sequence = if ($sequenceMatch.Success) {
            [int] $sequenceMatch.Groups[1].Value
        } else {
            -1
        }
        $probe.segmentCount = $segments.Count
        $probe.endList = $body.Contains('#EXT-X-ENDLIST')
        $probe.firstSegment = if ($segments.Count -gt 0) { $segments[0] } else { $null }
        $probe.lastSegment = if ($segments.Count -gt 0) { $segments[-1] } else { $null }
        $probe.ok = $true
    } catch {
        $probe.error = $_.Exception.GetType().Name
        if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {
            $probe.status = [int] $_.Exception.Response.StatusCode
        }
    }
    if ($ProbePath) {
        try {
            $probe | ConvertTo-Json -Compress -Depth 10 |
                Add-Content -LiteralPath $ProbePath -Encoding utf8
        } catch {
        }
    }
    return [pscustomobject] $probe
}

function Get-SegmentIndex([string] $Name) {
    $match = [regex]::Match($Name, '^segment-(\d{9})\.ts$')
    if ($match.Success) {
        return [int] $match.Groups[1].Value
    }
    return -1
}

function Get-LatestSamplesPath([string] $Root) {
    $directories = @(
        Get-ChildItem -LiteralPath $Root -Directory -ErrorAction SilentlyContinue |
            Sort-Object LastWriteTimeUtc -Descending
    )
    foreach ($directory in $directories) {
        $candidate = Join-Path $directory.FullName 'samples.jsonl'
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return $candidate
        }
    }
    return $null
}

function First-Progress([string] $SamplesPath) {
    if (-not $SamplesPath) {
        return $null
    }
    return Read-JsonLines $SamplesPath |
        Where-Object { $_.stage -eq 'first' } |
        Select-Object -First 1
}

function Assert-Check([bool] $Condition, [string] $Message) {
    if (-not $Condition) {
        throw $Message
    }
}

function New-FlvSample(
    [string] $FfmpegPath,
    [string] $OutputPath,
    [string] $VideoSource,
    [int] $Tone,
    [int] $DurationSeconds
) {
    $arguments = @(
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', $VideoSource,
        '-f', 'lavfi', '-i', "sine=frequency=${Tone}:sample_rate=48000",
        '-t', "$DurationSeconds",
        '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
        '-profile:v', 'main', '-level:v', '3.1', '-pix_fmt', 'yuv420p',
        '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-b:v', '800k',
        '-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k',
        '-flvflags', 'no_duration_filesize',
        $OutputPath
    )
    & $FfmpegPath @arguments
    if ($LASTEXITCODE -ne 0) {
        throw "生成 FLV 样片失败（FFmpeg $LASTEXITCODE）。"
    }
}

$ffmpegPath = Resolve-Executable $Ffmpeg 'FFmpeg'
if ([System.IO.Path]::GetExtension($ffmpegPath) -ne '.exe') {
    throw 'RLIVE_FFMPEG_PATH 必须指向完整的 ffmpeg.exe。'
}
$pythonPath = Resolve-Executable $Python 'Python'
$cargoPath = Resolve-Executable $Cargo 'Cargo'
$nshPath = Resolve-Executable $Nsh 'NSH'
$pwshPath = Join-Path $PSHOME 'pwsh.exe'
if (-not (Test-Path -LiteralPath $pwshPath -PathType Leaf)) {
    $pwshPath = Resolve-Executable 'pwsh' 'PowerShell 7'
}
if (-not (Test-Path -LiteralPath $measurePath -PathType Leaf)) {
    throw "找不到现有 NSH 测量脚本：$measurePath"
}
if (-not (Test-Path -LiteralPath $fixturePath -PathType Leaf)) {
    throw "找不到 FLV 验收夹具：$fixturePath"
}

$targetDir = if ($CargoTargetDir) {
    [System.IO.Path]::GetFullPath($CargoTargetDir)
} else {
    Join-Path $OutDir 'cargo-target'
}
New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
$driverExecutable = Join-Path $targetDir 'debug/examples/flv-recovery.exe'

$envNames = @(
    'CARGO_TARGET_DIR',
    'RLIVE_FFMPEG_PATH',
    'RLIVE_FLV_SOURCE_A',
    'RLIVE_FLV_SOURCE_B',
    'RLIVE_FLV_EVENT_LOG',
    'RLIVE_FLV_READY_FILE',
    'RLIVE_FLV_CLOSE_FILE',
    'NO_PROXY',
    'no_proxy'
)
$previousEnv = @{}
foreach ($name in $envNames) {
    $previousEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

$sourceProcess = $null
$proxyProcess = $null
$driverProcess = $null
$measureProcess = $null
$failure = $null
$summary = [ordered]@{
    status = 'failed'
    outDir = $OutDir
    seconds = $Seconds
    sampleMs = $SampleMs
    ffmpeg = $ffmpegPath
    sourceAProgram = 'testsrc2'
    sourceBProgram = 'testsrc2+hue=180'
}
$ffmpegPids = @()

try {
    Write-Output '生成短源 A（32 秒）与同编码、不同画面的源 B（90 秒）。'
    New-FlvSample $ffmpegPath $sampleA 'testsrc2=size=640x360:rate=30' 440 32
    New-FlvSample $ffmpegPath $sampleB 'testsrc2=size=640x360:rate=30,hue=h=180' 880 90
    $summary.sourceASize = (Get-Item -LiteralPath $sampleA).Length
    $summary.sourceBSize = (Get-Item -LiteralPath $sampleB).Length

    if (-not $SkipBuild) {
        $env:CARGO_TARGET_DIR = $targetDir
        Write-Output '构建 gated FLV 驱动（--features flv-remux）。'
        & $cargoPath build --manifest-path $manifestPath --example flv-recovery --features flv-remux
        if ($LASTEXITCODE -ne 0) {
            throw "构建 FLV 驱动失败（Cargo $LASTEXITCODE）。"
        }
    }
    if (-not (Test-Path -LiteralPath $driverExecutable -PathType Leaf)) {
        throw "FLV 驱动不存在：$driverExecutable"
    }

    $sourceArguments = @(
        '-u', $fixturePath, 'source',
        '--source-a', $sampleA,
        '--source-b', $sampleB,
        '--control-dir', $controlDir,
        '--log', $sourceLog,
        '--ready', $sourceReady,
        '--cut-after-ms', '16000'
    )
    $sourceProcess = Start-LoggedProcess $pythonPath $sourceArguments $sourceOut $sourceErr
    $sourceInfo = Wait-JsonFile $sourceReady $sourceProcess $sourceErr 'FLV 源服务'
    $sourcePort = [int] $sourceInfo.port
    $sourceADurationSeconds = [double] $sourceInfo.sourceADurationMs / 1000.0
    $summary.sourceADurationMs = $sourceInfo.sourceADurationMs
    $summary.sourceBDurationMs = $sourceInfo.sourceBDurationMs
    $summary.codecConfigMatch = [bool] $sourceInfo.configMatch
    Assert-Check ([bool] $sourceInfo.configMatch) '两路样片的 AAC/H.264 编解码配置不一致。'
    $sourceAUrl = "http://127.0.0.1:$sourcePort/a.flv"
    $sourceBUrl = "http://127.0.0.1:$sourcePort/b.flv"

    $env:CARGO_TARGET_DIR = $targetDir
    $env:RLIVE_FFMPEG_PATH = $ffmpegPath
    $env:RLIVE_FLV_SOURCE_A = $sourceAUrl
    $env:RLIVE_FLV_SOURCE_B = $sourceBUrl
    $env:RLIVE_FLV_EVENT_LOG = $driverLog
    $env:RLIVE_FLV_READY_FILE = $driverReady
    $env:RLIVE_FLV_CLOSE_FILE = $closeFile
    $env:NO_PROXY = '127.0.0.1,localhost'
    $env:no_proxy = '127.0.0.1,localhost'

    $driverArguments = @()
    $driverProcess = Start-LoggedProcess $driverExecutable $driverArguments $driverOut $driverErr
    $driverInfo = Wait-JsonFile $driverReady $driverProcess $driverErr 'FLV 中继就绪'
    $playbackUrl = [string] $driverInfo.playbackUrl
    $playbackUri = [Uri] $playbackUrl
    Assert-Check ($playbackUri.Scheme -eq 'http') 'FLV 中继没有返回本机 HTTP HLS 地址。'
    Assert-Check ($playbackUri.Host -in @('127.0.0.1', 'localhost')) 'FLV 中继地址不在回环主机。'
    $summary.relayOpenedAtMs = [double] $driverInfo.openedAtMs
    Write-Output "FLV 中继已就绪：127.0.0.1:$($playbackUri.Port)"

    $manifestDeadline = [DateTime]::UtcNow.AddSeconds(45)
    $readyManifest = $null
    while ([DateTime]::UtcNow -lt $manifestDeadline) {
        $readyManifest = Get-ManifestInfo $playbackUrl $manifestProbeLog
        if ($readyManifest.ok -and $readyManifest.segmentCount -eq 8 -and -not $readyManifest.endList) {
            break
        }
        Start-Sleep -Milliseconds 250
    }
    $summary.lastManifestProbe = [ordered]@{
        ok = $readyManifest.ok
        status = $readyManifest.status
        contentType = $readyManifest.contentType
        bytes = $readyManifest.bytes
        contentDotNetType = $readyManifest.contentDotNetType
        sequence = $readyManifest.sequence
        segmentCount = $readyManifest.segmentCount
        endList = $readyManifest.endList
        error = $readyManifest.error
        log = $manifestProbeLog
    }
    Assert-Check (
        $readyManifest.ok -and $readyManifest.segmentCount -eq 8 -and -not $readyManifest.endList
    ) (
        "回环 HLS 没有形成 8 分片、无 ENDLIST 的生产滑动清单：" +
        "status=$($readyManifest.status)，type=$($readyManifest.contentDotNetType)，" +
        "bytes=$($readyManifest.bytes)，segments=$($readyManifest.segmentCount)，" +
        "sequence=$($readyManifest.sequence)，endList=$($readyManifest.endList)，" +
        "error=$($readyManifest.error)。诊断：$manifestProbeLog"
    )
    $summary.readySegmentCount = $readyManifest.segmentCount
    $summary.readyManifestSequence = $readyManifest.sequence

    $proxyArguments = @(
        '-u', $fixturePath, 'hls-proxy',
        '--target', $playbackUrl,
        '--log', $hlsLog,
        '--ready', $proxyReady
    )
    $proxyProcess = Start-LoggedProcess $pythonPath $proxyArguments $proxyOut $proxyErr
    $proxyInfo = Wait-JsonFile $proxyReady $proxyProcess $proxyErr 'HLS 请求记录代理'
    $proxyUrl = "http://127.0.0.1:$([int] $proxyInfo.port)/index.m3u8"

    $measureArguments = @(
        '-NoProfile', '-File', $measurePath,
        '-HlsUrl', $proxyUrl,
        '-Seconds', "$Seconds",
        '-SampleMs', "$SampleMs",
        '-FirstProgressTimeoutSec', '30',
        '-StaleMs', '3000',
        '-OutDir', $measureOut,
        '-Nsh', $nshPath,
        '-AllowShort'
    )
    $measureProcess = Start-LoggedProcess $pwshPath $measureArguments $measureOutLog $measureErrLog

    $samplesPath = $null
    $firstProgress = $null
    $firstDeadline = [DateTime]::UtcNow.AddSeconds(75)
    while ([DateTime]::UtcNow -lt $firstDeadline) {
        $samplesPath = Get-LatestSamplesPath $measureOut
        $firstProgress = First-Progress $samplesPath
        if ($firstProgress) {
            break
        }
        if ($measureProcess.HasExited) {
            $detail = [string] (Read-TextOrEmpty $measureErrLog)
            throw "NSH 测量在首个进度前退出（$($measureProcess.ExitCode)）。$detail"
        }
        Start-Sleep -Milliseconds 250
    }
    Assert-Check ($null -ne $firstProgress) 'NSH 真实窗口在截断前没有收到正向媒体进度。'
    $summary.firstProgressWallMs = [double] $firstProgress.wallMs
    $summary.firstProgressMedia = [double] $firstProgress.media
    Write-Output ("NSH 已起播：media={0:N2}s；等待 3 秒后截断源 A。" -f [double] $firstProgress.media)
    Start-Sleep -Seconds 3
    Assert-Check (-not $measureProcess.HasExited) 'NSH 测量在截断前已退出。'
    $cutTriggeredAtMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    New-Item -ItemType File -Path $cutFile -Force | Out-Null
    $summary.cutTriggeredAtMs = $cutTriggeredAtMs
    Write-Output '已通知源 A 在下一个 FLV tag 截断，并等待 refresh 接入源 B。'

    $refreshDeadline = [DateTime]::UtcNow.AddSeconds(40)
    $sourceAEnd = $null
    $sourceBStart = $null
    $refreshEvent = $null
    while ([DateTime]::UtcNow -lt $refreshDeadline) {
        $sourceEvents = Read-JsonLines $sourceLog
        $driverEvents = Read-JsonLines $driverLog
        $sourceAEnd = $sourceEvents |
            Where-Object { $_.event -eq 'source_end' -and $_.source -eq '/a.flv' -and $_.truncated } |
            Select-Object -First 1
        $sourceBStart = $sourceEvents |
            Where-Object { $_.event -eq 'source_start' -and $_.source -eq '/b.flv' } |
            Select-Object -First 1
        $refreshEvent = $driverEvents |
            Where-Object { $_.event -eq 'refresh_requested' } |
            Select-Object -First 1
        if ($sourceAEnd -and $sourceBStart -and $refreshEvent) {
            break
        }
        if ($measureProcess.HasExited -and -not ($sourceAEnd -and $sourceBStart -and $refreshEvent)) {
            break
        }
        Start-Sleep -Milliseconds 250
    }
    Assert-Check ($null -ne $sourceAEnd) '源 A 没有记录到故意截断。'
    Assert-Check ($null -ne $refreshEvent) '中继没有在截断后请求 refresh。'
    Assert-Check ($null -ne $sourceBStart) 'refresh 后没有连接源 B。'
    $summary.sourceATruncated = $true
    $summary.refreshCount = @(
        Read-JsonLines $driverLog | Where-Object { $_.event -eq 'refresh_requested' }
    ).Count
    $summary.sourceBStartAtMs = [double] $sourceBStart.atMs

    $preCutHls = @(Read-JsonLines $hlsLog | Where-Object {
        $_.event -eq 'hls_request' -and [double] $_.atMs -lt $cutTriggeredAtMs
    })
    $preCutManifests = @($preCutHls | Where-Object {
        $_.kind -eq 'manifest' -and $_.status -eq 200
    })
    $preCutSequence = if ($preCutManifests.Count -gt 0) {
        [int] ($preCutManifests | Measure-Object -Property sequence -Maximum).Maximum
    } else {
        [int] $readyManifest.Sequence
    }
    $preCutSegments = @($preCutHls | Where-Object { $_.kind -eq 'segment' } |
        ForEach-Object { [int] $_.segmentIndex })
    $preCutMaxSegment = if ($preCutSegments.Count -gt 0) {
        [int] ($preCutSegments | Measure-Object -Maximum).Maximum
    } else {
        Get-SegmentIndex ([string] $readyManifest.LastSegment)
    }
    $summary.manifestSequenceBeforeCut = $preCutSequence
    $summary.segmentIndexBeforeCut = $preCutMaxSegment

    $postCutDeadline = [DateTime]::UtcNow.AddSeconds([Math]::Max(50, $Seconds + 20))
    $crossedSourceA = $false
    $newSegmentRequested = $false
    $sequenceAdvanced = $false
    $lastPostCutMedia = $null
    while ([DateTime]::UtcNow -lt $postCutDeadline) {
        $rows = Read-JsonLines $samplesPath
        $postCutRows = @($rows | Where-Object {
            $_.stage -in @('sample', 'final') -and
            $null -ne $_.media -and
            [double] $_.wallMs -ge $cutTriggeredAtMs
        })
        if ($postCutRows.Count -gt 0) {
            $lastPostCutMedia = [double] (
                $postCutRows | Measure-Object -Property media -Maximum
            ).Maximum
            $crossedSourceA = $lastPostCutMedia -gt ($sourceADurationSeconds + 2.0)
        }
        $postCutHls = @(Read-JsonLines $hlsLog | Where-Object {
            $_.event -eq 'hls_request' -and [double] $_.atMs -ge $cutTriggeredAtMs
        })
        $newSegmentRequested = @($postCutHls | Where-Object {
            $_.kind -eq 'segment' -and [int] $_.segmentIndex -gt $preCutMaxSegment
        }).Count -gt 0
        $postCutManifests = @($postCutHls | Where-Object {
            $_.kind -eq 'manifest' -and $_.status -eq 200
        })
        $sequenceAdvanced = @($postCutManifests | Where-Object {
            [int] $_.sequence -gt $preCutSequence
        }).Count -gt 0
        if ($crossedSourceA -and $newSegmentRequested -and $sequenceAdvanced) {
            break
        }
        if ($measureProcess.HasExited) {
            break
        }
        Start-Sleep -Milliseconds 250
    }

    if (-not $measureProcess.WaitForExit(($Seconds + 120) * 1000)) {
        Stop-ProcessTree $measureProcess
        throw 'NSH 测量没有在预期时间内完成。'
    }
    if ($measureProcess.ExitCode -ne 0) {
        $measureDetail = [string] (Read-TextOrEmpty $measureErrLog)
        $measureSummary = [string] (
            Read-TextOrEmpty (Join-Path (Split-Path -Parent $samplesPath) 'summary.txt')
        )
        throw (
            "NSH 测量失败（退出码 $($measureProcess.ExitCode)）。" +
            $measureDetail + $measureSummary
        )
    }

    $driverChildren = @(
        Get-CimInstance Win32_Process -Filter "ParentProcessId = $($driverProcess.Id)" `
            -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -eq 'ffmpeg.exe' }
    )
    $ffmpegPids = @($driverChildren | ForEach-Object { [int] $_.ProcessId })
    $summary.ffmpegChildCount = $ffmpegPids.Count
    Assert-Check ($ffmpegPids.Count -ge 1) '没有观察到中继启动的 FFmpeg 子进程。'

    New-Item -ItemType File -Path $closeFile -Force | Out-Null
    if (-not $driverProcess.WaitForExit(60000)) {
        Stop-ProcessTree $driverProcess
        throw 'FLV 驱动关闭后没有及时退出。'
    }
    Assert-Check ($driverProcess.ExitCode -eq 0) "FLV 驱动退出码为 $($driverProcess.ExitCode)，请检查 driver.jsonl。"

    $sourceEvents = Read-JsonLines $sourceLog
    $driverEvents = Read-JsonLines $driverLog
    $hlsEvents = Read-JsonLines $hlsLog
    $rows = Read-JsonLines $samplesPath
    $firstProgress = $rows | Where-Object { $_.stage -eq 'first' } | Select-Object -First 1
    $sourceAEnd = $sourceEvents |
        Where-Object { $_.event -eq 'source_end' -and $_.source -eq '/a.flv' -and $_.truncated } |
        Select-Object -First 1
    $sourceBStart = $sourceEvents |
        Where-Object { $_.event -eq 'source_start' -and $_.source -eq '/b.flv' } |
        Select-Object -First 1
    $refreshEvent = $driverEvents |
        Where-Object { $_.event -eq 'refresh_requested' } |
        Select-Object -First 1
    $listenerClosed = $driverEvents | Where-Object { $_.event -eq 'listener_closed' } | Select-Object -Last 1
    $resourcesReleased = $driverEvents | Where-Object { $_.event -eq 'resources_released' } | Select-Object -Last 1
    $manifestEvents = @($hlsEvents | Where-Object {
        $_.event -eq 'hls_request' -and $_.kind -eq 'manifest' -and $_.status -eq 200
    })
    $postCutHls = @($hlsEvents | Where-Object {
        $_.event -eq 'hls_request' -and [double] $_.atMs -ge $cutTriggeredAtMs
    })
    $postCutManifests = @($postCutHls | Where-Object {
        $_.kind -eq 'manifest' -and $_.status -eq 200
    })
    $postCutSequence = if ($postCutManifests.Count -gt 0) {
        [int] ($postCutManifests | Measure-Object -Property sequence -Maximum).Maximum
    } else {
        -1
    }
    $preCutMaxRequested = if ($preCutSegments.Count -gt 0) {
        [int] ($preCutSegments | Measure-Object -Maximum).Maximum
    } else {
        $preCutMaxSegment
    }
    $newSegments = @($postCutHls | Where-Object {
        $_.kind -eq 'segment' -and [int] $_.segmentIndex -gt $preCutMaxRequested
    })
    $mediaRows = @($rows | Where-Object {
        $_.stage -in @('sample', 'final') -and $null -ne $_.media
    })
    $lastMedia = if ($mediaRows.Count -gt 0) {
        [double] ($mediaRows | Measure-Object -Property media -Maximum).Maximum
    } else {
        -1
    }
    $postCutRows = @($mediaRows | Where-Object {
        [double] $_.wallMs -ge $cutTriggeredAtMs
    })
    $lastPostCutMedia = if ($postCutRows.Count -gt 0) {
        [double] ($postCutRows | Measure-Object -Property media -Maximum).Maximum
    } else {
        -1
    }
    $framesStillRunning = @()
    foreach ($processId in $ffmpegPids) {
        if (Get-Process -Id $processId -ErrorAction SilentlyContinue) {
            $framesStillRunning += $processId
        }
    }

    Assert-Check ($null -ne $firstProgress) 'samples 中没有首个进度。'
    $firstBeforeCutMs = [double] $cutTriggeredAtMs - [double] $firstProgress.wallMs
    Assert-Check ($firstBeforeCutMs -ge 2000) '原生媒体启动没有明显早于截断。'
    Assert-Check ([bool] $sourceAEnd.truncated) '源 A 不是故意截断结束。'
    Assert-Check ($null -ne $refreshEvent) '缺少 refresh 事件。'
    Assert-Check ($null -ne $sourceBStart) '缺少源 B 请求。'
    Assert-Check ($postCutSequence -gt $preCutSequence) (
        "截断后 HLS 序号没有滑动：before=$preCutSequence，after=$postCutSequence"
    )
    Assert-Check ($newSegments.Count -gt 0) '截断后 NSH 没有请求更晚的新分片。'
    Assert-Check ($lastMedia -gt ($sourceADurationSeconds + 2.0)) (
        "NSH 媒体时间没有越过源 A 总时长：media=$lastMedia，sourceA=$sourceADurationSeconds"
    )
    Assert-Check (@($manifestEvents | Where-Object { $_.endlist }).Count -eq 0) 'HLS 清单出现了 ENDLIST。'
    Assert-Check (@($manifestEvents | Where-Object { [int] $_.segmentCount -eq 8 }).Count -gt 0) (
        '没有观察到包含 8 个实际分片的 HLS 清单。'
    )
    Assert-Check ($null -ne $listenerClosed) '驱动没有确认监听关闭。'
    Assert-Check ($null -ne $resourcesReleased -and [bool] $resourcesReleased.released) '驱动没有确认临时资源释放。'
    Assert-Check ([int] $resourcesReleased.tempDirsRemaining -eq 0) '仍有 FLV 临时目录残留。'
    Assert-Check ($framesStillRunning.Count -eq 0) '关闭后仍有 FFmpeg 子进程运行。'

    $summary.status = 'passed'
    $summary.codecConfigMatch = [bool] $sourceInfo.configMatch
    $summary.firstProgressBeforeCutMs = $firstBeforeCutMs
    $summary.refreshCount = @($driverEvents | Where-Object { $_.event -eq 'refresh_requested' }).Count
    $summary.manifestSequenceBeforeCut = $preCutSequence
    $summary.manifestSequenceAfterCut = $postCutSequence
    $summary.segmentIndexRequestedBeforeCut = $preCutMaxRequested
    $summary.newSegmentRequestsAfterCut = $newSegments.Count
    $summary.manifestSegmentCount = [int] (
        $manifestEvents | Measure-Object -Property segmentCount -Maximum
    ).Maximum
    $summary.endListObserved = @($manifestEvents | Where-Object { $_.endlist }).Count -gt 0
    $summary.mediaBeforeCut = [double] $firstProgress.media
    $summary.mediaAfterCut = $lastPostCutMedia
    $summary.lastMedia = $lastMedia
    $summary.sourceADurationSeconds = $sourceADurationSeconds
    $summary.crossedSourceADuration = $lastMedia -gt ($sourceADurationSeconds + 2.0)
    $summary.listenerClosed = $null -ne $listenerClosed
    $summary.tempResourcesReleased = [bool] $resourcesReleased.released
    $summary.ffmpegChildrenExited = $framesStillRunning.Count -eq 0
    $summary.measureExitCode = $measureProcess.ExitCode
    $summary.measureRunDir = Split-Path -Parent $samplesPath
} catch {
    $failure = $_
    $summary.reason = [string] $_.Exception.Message
    $summary.exceptionType = $_.Exception.GetType().FullName
    $summary.scriptStackTrace = [string] $_.ScriptStackTrace
    if ($_.InvocationInfo) {
        $summary.failedScriptLine = [int] $_.InvocationInfo.ScriptLineNumber
        $summary.failedCommand = [string] $_.InvocationInfo.MyCommand.Name
    }
} finally {
    if ($driverProcess -and -not $driverProcess.HasExited) {
        New-Item -ItemType File -Path $closeFile -Force | Out-Null
        if (-not $driverProcess.WaitForExit(10000)) {
            Stop-ProcessTree $driverProcess
        }
    }
    Stop-ProcessTree $measureProcess
    Stop-ProcessTree $proxyProcess
    Stop-ProcessTree $sourceProcess
    foreach ($processId in $ffmpegPids) {
        if (Get-Process -Id $processId -ErrorAction SilentlyContinue) {
            Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue
        }
    }
    foreach ($name in $envNames) {
        if ($null -eq $previousEnv[$name]) {
            Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue
        } else {
            Set-Item -Path "Env:$name" -Value $previousEnv[$name]
        }
    }
}

$json = $summary | ConvertTo-Json -Depth 20
[System.IO.File]::WriteAllText($summaryPath, $json + "`n", [System.Text.UTF8Encoding]::new($false))

if ($null -ne $failure) {
    throw $failure
}

Write-Output "FLV 中断恢复验收通过：源 A 截断前已起播 $firstBeforeCutMs ms，"
Write-Output "NSH 媒体时间 $lastMedia 秒越过源 A 的 $sourceADurationSeconds 秒；"
Write-Output "HLS 序号 $preCutSequence → $postCutSequence，截断后请求 $($newSegments.Count) 个更新分片，无 ENDLIST。"
Write-Output "监听、FFmpeg 子进程和临时目录均已释放。报告：$summaryPath"
