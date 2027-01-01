#Requires -Version 7.0

<#
.SYNOPSIS
构建并验证 rLiveN 的 Windows NSH mixed 应用。

.DESCRIPTION
Package 和 All 只在 GitHub Actions 编译发行版，使用
`nsh -v package --target windows` 并检查实际生成的 runner 的依赖和产物。
Verify 验收已有产物，不重新打包。本地开发直接使用 `nsh run --target windows`。
#>

[CmdletBinding()]
param(
    [ValidateSet("Run", "Package", "Verify", "All")]
    [string]$Mode = "Package",

    [string]$ProjectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path,

    [string]$NshPath = "nsh",

    [string]$OutDir,
    [string]$EvidenceDir,
    [string]$VcVarsPath,
    [int]$LaunchTimeoutSeconds = 45
)

$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $false

if (-not $IsWindows) {
    throw "scripts/nsh-windows.ps1 只能在 Windows 上运行。"
}

if ($Mode -in @("Package", "All") -and $env:GITHUB_ACTIONS -ne "true") {
    throw "发行版仅在 GitHub Actions 中构建；本地请用 nsh run --target windows 调试 Debug 版。"
}

function Write-Step([string]$Message) {
    Write-Host ""
    Write-Host "== $Message ==" -ForegroundColor Cyan
}

function Write-Ok([string]$Message) {
    Write-Host "OK: $Message" -ForegroundColor Green
}

function Write-Warn([string]$Message) {
    Write-Host "WARN: $Message" -ForegroundColor Yellow
}

function Resolve-FullPath([string]$Path, [string]$BasePath) {
    if (-not [IO.Path]::IsPathRooted($Path)) {
        $Path = Join-Path $BasePath $Path
    }
    return [IO.Path]::GetFullPath($Path)
}

function Resolve-NshPath([string]$Path) {
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        return [IO.Path]::GetFullPath($Path)
    }
    $command = Get-Command nsh -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($command) {
        return $command.Source
    }
    throw "找不到 NSH：$Path"
}

function Import-MsvcEnvironment([string]$ExplicitVcVars) {
    if ($env:VSCMD_ARG_TGT_ARCH -eq "x64" -and
        (Get-Command link.exe -CommandType Application -ErrorAction SilentlyContinue)) {
        return
    }

    $candidates = @()
    if ($ExplicitVcVars) {
        $candidates += $ExplicitVcVars
    }
    $candidates += @(
        "D:\VS\BuildTools\VC\Auxiliary\Build\vcvars64.bat",
        (Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"),
        (Join-Path $env:ProgramFiles "Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat"),
        (Join-Path $env:ProgramFiles "Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat")
    )

    $vswhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
    if (Test-Path -LiteralPath $vswhere -PathType Leaf) {
        $installation = & $vswhere -latest -products * `
            -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 `
            -property installationPath 2>$null
        if ($LASTEXITCODE -eq 0 -and $installation) {
            $candidates += Join-Path $installation "VC\Auxiliary\Build\vcvars64.bat"
        }
    }

    $vcvars = $candidates |
        Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } |
        Select-Object -First 1
    if (-not $vcvars) {
        Write-Warn "未找到 vcvars64.bat；若 cargo 已能链接则继续，否则请设置 -VcVarsPath。"
        return
    }

    Write-Host "Loading MSVC environment: $vcvars"
    $command = "call `"$vcvars`" >nul && set"
    $environment = & cmd.exe /d /s /c $command 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "vcvars64.bat 失败：$vcvars"
    }
    foreach ($line in $environment) {
        $match = [regex]::Match([string]$line, '^([^=]+)=(.*)$')
        if ($match.Success) {
            [Environment]::SetEnvironmentVariable(
                $match.Groups[1].Value,
                $match.Groups[2].Value,
                "Process"
            )
        }
    }
}

function Invoke-LoggedCommand(
    [string]$FilePath,
    [string[]]$Arguments,
    [string]$LogPath,
    [string]$Label
) {
    Write-Host "> $Label"
    & $FilePath @Arguments 2>&1 |
        Tee-Object -FilePath $LogPath |
        Out-Host
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "$Label 失败（exit $exitCode）。日志：$LogPath"
    }
}

function Get-NshVersion([string]$Path) {
    $text = & $Path --version 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) {
        throw "nsh --version 失败：$Path"
    }
    return $text.Trim()
}

function Get-FeatureChoices([string]$LogPath) {
    $text = Get-Content -LiteralPath $LogPath -Raw -Encoding utf8
    $text = [regex]::Replace($text, "$([char]27)\[[0-9;?]*[A-Za-z]", "")
    $choices = [ordered]@{}

    foreach ($line in ($text -split "`r?`n")) {
        $match = [regex]::Match(
            $line,
            '(?i)(keep|leave out)\s+`([^`]+)`:\s*(.*)$'
        )
        if (-not $match.Success) {
            continue
        }
        $choices[$match.Groups[2].Value] = [pscustomobject]@{
            Keep = $match.Groups[1].Value -ieq "keep"
            Why = $match.Groups[3].Value.Trim()
        }
    }

    if ($choices.Count -eq 0) {
        throw "没有从 nsh -v package 日志中读到 runner feature 选择：$LogPath"
    }
    return $choices
}

function Assert-ReleaseRunnerGraph(
    [System.Collections.IDictionary]$Choices,
    [string]$PackageLog,
    [string]$Stamp
) {
    if (-not $Choices.Contains("webview")) {
        throw "nsh -v package 没有报告 webview feature 的选择。"
    }
    if ($Choices["webview"].Keep) {
        throw "release runner 保留了 webview feature：$($Choices['webview'].Why)"
    }

    $kept = @($Choices.Keys | Where-Object { $Choices[$_].Keep })
    $leftOut = @($Choices.Keys | Where-Object { -not $Choices[$_].Keep })

    $runnerDir = Join-Path $NativeDir ".nsh\rust-describe\windows-app"
    $runnerManifest = Join-Path $runnerDir "Cargo.toml"
    $runnerMain = Join-Path $runnerDir "main.rs"
    if (-not (Test-Path -LiteralPath $runnerManifest -PathType Leaf)) {
        throw "真正的 release runner 未生成：$runnerManifest"
    }
    if (-not (Test-Path -LiteralPath $runnerMain -PathType Leaf)) {
        throw "真正的 release runner 入口未生成：$runnerMain"
    }

    $manifestText = Get-Content -LiteralPath $runnerManifest -Raw -Encoding utf8
    $mainText = Get-Content -LiteralPath $runnerMain -Raw -Encoding utf8
    $packageMatch = [regex]::Match(
        $manifestText,
        '(?ms)^\[package\]\s*.*?^name\s*=\s*"([^"]+)"'
    )
    if (-not $packageMatch.Success) {
        throw "生成的 windows-app Cargo.toml 没有 package name：$runnerManifest"
    }
    $runnerPackage = $packageMatch.Groups[1].Value
    if ($runnerPackage -notmatch "-windows-app$") {
        throw "生成的不是 release runner 包：$runnerPackage"
    }
    if ($manifestText -notmatch "nsh-windows-app") {
        throw "windows-app 没有依赖 nsh-windows-app。"
    }
    if ($mainText -notmatch "windows_subsystem") {
        throw "windows-app 不是 windowed release runner：缺少 windows_subsystem。"
    }
    if ($mainText -notmatch "nsh_windows_app") {
        throw "windows-app 没有调用 nsh_windows_app。"
    }

    $cargo = Get-Command cargo -CommandType Application -ErrorAction Stop
    $treeLog = Join-Path $EvidenceDir "cargo-tree-$Stamp.log"
    $featureList = $kept -join ","
    $treeArguments = @(
        "tree",
        "--manifest-path", $runnerManifest,
        "-p", $runnerPackage,
        "--target", "x86_64-pc-windows-msvc",
        "--no-default-features",
        "--features", $featureList,
        "--edges", "normal,build",
        "--locked",
        "--prefix", "none"
    )
    Invoke-LoggedCommand `
        -FilePath $cargo.Source `
        -Arguments $treeArguments `
        -LogPath $treeLog `
        -Label "cargo tree ($runnerPackage, Windows normal/build)"

    $treeText = Get-Content -LiteralPath $treeLog -Raw -Encoding utf8
    $forbidden = @(
        "webview2-com",
        "webview2-com-sys",
        "wry",
        "tauri",
        "nsh-dev",
        "nsh-testing"
    )
    foreach ($package in $forbidden) {
        $pattern = "(?m)^" + [regex]::Escape($package) + "\s+v"
        if ($treeText -match $pattern) {
            throw "release runner 依赖了禁止项：$package。依赖树：$treeLog"
        }
    }
    foreach ($required in @("nsh-platform-windows", "rlive-native")) {
        if ($treeText -notmatch ("(?m)^" + [regex]::Escape($required) + "\s+v")) {
            throw "release runner 依赖树缺少 $required：$treeLog"
        }
    }
    if ($treeText -notmatch '(?m)^nsh-platform-windows v[^ ]+ \([^\r\n]*[\\/]\.nsh[\\/]nsh-platform-windows-[^)]+\)') {
        throw "发行宿主未使用带后台视频修复的 NSH：$treeLog"
    }

    $reportPath = Join-Path $EvidenceDir "release-runner-$Stamp.json"
    $report = [ordered]@{
        generatedAt = (Get-Date).ToUniversalTime().ToString("o")
        nshVersion = Get-NshVersion $NshPath
        packageLog = $PackageLog
        cargoTreeLog = $treeLog
        target = "x86_64-pc-windows-msvc"
        edges = @("normal", "build")
        runnerManifest = $runnerManifest
        runnerPackage = $runnerPackage
        keptFeatures = @($kept)
        leftOutFeatures = @($leftOut)
        webview = [ordered]@{
            keep = $false
            why = $Choices["webview"].Why
        }
        forbiddenPackages = @($forbidden)
    }
    $report | ConvertTo-Json -Depth 6 |
        Set-Content -LiteralPath $reportPath -Encoding utf8

    Write-Ok "webview 被明确排除：$($Choices['webview'].Why)"
    Write-Ok "release runner：$runnerPackage"
    Write-Ok "feature：$($kept -join ', ')"
    Write-Ok "禁止依赖未出现：$($forbidden -join ', ')"
    Write-Host "Cargo tree: $treeLog"
    Write-Host "Evidence:   $reportPath"
    return $report
}

function Get-LatestPackageLog {
    $log = Get-ChildItem -LiteralPath $EvidenceDir -Filter "package-*.log" -File `
        -ErrorAction SilentlyContinue |
        Sort-Object LastWriteTimeUtc -Descending |
        Select-Object -First 1
    if (-not $log) {
        throw "没有找到 package-*.log；Verify 需要同一 CI 构建的打包日志。发行前验收见 docs/zh/发布流程.md。"
    }
    return $log.FullName
}

function Get-MediaRuntimeFiles([string]$AppDir) {
    foreach ($library in @("avutil", "avcodec", "avformat")) {
        $dlls = @(Get-ChildItem -LiteralPath $AppDir -Filter "$library-*.dll" -File)
        if ($dlls.Count -ne 1) { throw "录制运行库 $library 缺失或存在多份：$AppDir" }
        $dlls[0]
    }
    foreach ($name in @(
        "FFmpeg-LICENSE.txt", "FFmpeg-README.txt",
        "libmpv-2.dll", "libmpv-LICENSE.txt", "libmpv-LGPL-3.0.txt", "libmpv-GPL-3.0.txt", "libmpv-README.txt"
    )) {
        Get-Item -LiteralPath (Join-Path $AppDir $name)
    }
}

function Update-MediaRelease([string]$Name, [string]$Stamp) {
    $appDir = Join-Path $OutDir $Name
    & (Join-Path $PSScriptRoot "prepare-windows-ffmpeg.ps1") -ProjectRoot $ProjectRoot -StageDestination $appDir
    & (Join-Path $PSScriptRoot "prepare-windows-mpv.ps1") -StageDestination $appDir
    $manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding utf8 | ConvertFrom-Json
    foreach ($archiveName in @("$Name.zip", "$Name-$($manifest.version)-windows-x86_64.zip")) {
        $archivePath = Join-Path $OutDir $archiveName
        if (-not (Test-Path -LiteralPath $archivePath -PathType Leaf)) {
            if ($archiveName -eq "$Name.zip") { continue }
            throw "NSH updater 归档缺失：$archivePath"
        }
        $archive = [IO.Compression.ZipFile]::Open($archivePath, [IO.Compression.ZipArchiveMode]::Update)
        try {
            foreach ($file in (Get-MediaRuntimeFiles $appDir)) {
                $entry = "$Name/$($file.Name)"
                $archive.GetEntry($entry)?.Delete()
                $null = [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $entry)
            }
        } finally {
            $archive.Dispose()
        }
    }

    $setup = Join-Path $OutDir "$Name-setup.exe"
    if (Test-Path -LiteralPath $setup) {
        Remove-Item -LiteralPath $setup -Force
        $compiler = (Get-Command ISCC.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
        if (!$compiler) {
            $compiler = @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA) |
                ForEach-Object { (Join-Path $_ "Inno Setup 6\ISCC.exe"), (Join-Path $_ "Programs\Inno Setup 6\ISCC.exe") } |
                Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
                Select-Object -First 1
        }
        if (!$compiler) { throw "NSH 生成了安装器，但未找到用于重新打包媒体运行库的 ISCC.exe。" }
        Invoke-LoggedCommand -FilePath $compiler -Arguments @("/Q", "/O$OutDir", (Join-Path $OutDir "$Name.iss")) `
            -LogPath (Join-Path $EvidenceDir "installer-$Stamp.log") -Label "打包带媒体运行库的安装器"
    }
}

function Invoke-PackageBuild {
    $cargo = Get-Command cargo -CommandType Application -ErrorAction Stop
    if (-not $cargo) {
        throw "找不到 cargo；Package 需要 Rust 工具链。"
    }
    Import-MsvcEnvironment $VcVarsPath
    & (Join-Path $PSScriptRoot "prepare-windows-ffmpeg.ps1") -ProjectRoot $ProjectRoot

    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $packageLog = Join-Path $EvidenceDir "package-$stamp.log"
    Write-Step "nsh -v package --target windows"
    Invoke-LoggedCommand `
        -FilePath $NshPath `
        -Arguments @("-v", "package", $NativeDir, "--target", "windows", "-o", $OutDir) `
        -LogPath $packageLog `
        -Label "nsh package"

    $packageText = Get-Content -LiteralPath $packageLog -Raw -Encoding utf8
    if ($packageText -match "did not build, so it has the prebuilt one") {
        throw "NSH 回退到了预构建 runner，不能作为本次 release 依赖证据。"
    }
    $manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding utf8 | ConvertFrom-Json
    Update-MediaRelease -Name $manifest.name -Stamp $stamp

    $choices = Get-FeatureChoices $packageLog
    return Assert-ReleaseRunnerGraph -Choices $choices -PackageLog $packageLog -Stamp $stamp
}

function Assert-PackageArtifacts {
    $manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding utf8 |
        ConvertFrom-Json
    $name = [string]$manifest.name
    $id = [string]$manifest.id
    if (-not $name -or -not $id) {
        throw "nsh.json 缺少 name 或 id。"
    }

    $appOutput = Join-Path $OutDir $name
    $exe = Join-Path $appOutput "$name.exe"
    $bundle = Join-Path $appOutput "nsh\bundle.nshc"
    $appJson = Join-Path $appOutput "nsh\app.json"
    $archive = Join-Path $OutDir "$name.zip"
    $updateArchive = Join-Path $OutDir "$name-$($manifest.version)-windows-x86_64.zip"

    foreach ($path in @($exe, $bundle, $appJson, $archive, $updateArchive)) {
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
            throw "打包产物缺失：$path"
        }
    }
    if ((Get-Item -LiteralPath $exe).Length -le 0) {
        throw "打包 exe 为空：$exe"
    }
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        foreach ($file in (Get-MediaRuntimeFiles $appOutput)) {
            if ($null -eq $zip.GetEntry("$name/$($file.Name)")) {
                throw "便携 ZIP 缺少媒体运行库文件：$($file.Name)"
            }
        }
    } finally {
        $zip.Dispose()
    }
    $updateZip = [IO.Compression.ZipFile]::OpenRead($updateArchive)
    try {
        foreach ($file in (Get-MediaRuntimeFiles $appOutput)) {
            if ($null -eq $updateZip.GetEntry("$name/$($file.Name)")) {
                throw "NSH updater ZIP 缺少媒体运行库文件：$($file.Name)"
            }
        }
    } finally {
        $updateZip.Dispose()
    }

    $info = Get-Content -LiteralPath $appJson -Raw -Encoding utf8 |
        ConvertFrom-Json
    if ([string]$info.name -ne $name) {
        throw "app.json name 不匹配：$($info.name) != $name"
    }
    if ([string]$info.id -ne $id) {
        throw "app.json id 不匹配：$($info.id) != $id"
    }
    if ([string]$info.window.title -ne $manifest.window.title) {
        throw "app.json 窗口标题不匹配：$($info.window.title)"
    }
    if ([int]$info.window.defaultSize.width -ne 1280 -or
        [int]$info.window.defaultSize.height -ne 720) {
        throw "app.json 默认窗口尺寸不是 1280x720。"
    }

    Write-Ok "打包产物完整：$exe"
    return [pscustomobject]@{
        Name = $name
        Id = $id
        Exe = $exe
        AppDir = $appOutput
        Archive = $archive
        AppJson = $appJson
    }
}

function Wait-NativeWindow(
    [System.Diagnostics.Process]$Process,
    [string]$ExpectedTitle,
    [int]$TimeoutSeconds
) {
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    while ([DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 250
        try {
            $Process.Refresh()
        } catch {
            throw "原生进程在窗口出现前退出。"
        }
        if ($Process.HasExited) {
            throw "原生进程在窗口出现前退出（exit $($Process.ExitCode)）。"
        }
        if ($Process.MainWindowHandle -ne [IntPtr]::Zero -and
            $Process.MainWindowTitle -eq $ExpectedTitle) {
            return [pscustomobject]@{
                Handle = $Process.MainWindowHandle
                Title = $Process.MainWindowTitle
            }
        }
    }
    throw "等待标题为 '$ExpectedTitle' 的原生窗口超时（${TimeoutSeconds}s）。"
}

function Invoke-PackagedLaunch([pscustomobject]$Artifacts) {
    Write-Step "launch packaged release runner"
    $guardPath = Join-Path $env:TEMP (
        "rlive-nsh-db-guard-" + [guid]::NewGuid().ToString("N") + "\rlive.db"
    )
    $hadGuard = Test-Path Env:\RLIVE_DB_PATH
    $previousGuard = $env:RLIVE_DB_PATH
    $process = $null

    try {
        $env:RLIVE_DB_PATH = $guardPath
        if (Test-Path -LiteralPath $guardPath) {
            throw "临时数据库保护路径不应存在：$guardPath"
        }

        $process = Start-Process `
            -FilePath $Artifacts.Exe `
            -WorkingDirectory $Artifacts.AppDir `
            -PassThru
        $window = Wait-NativeWindow `
            -Process $process `
            -ExpectedTitle $Artifacts.Name `
            -TimeoutSeconds $LaunchTimeoutSeconds

        Start-Sleep -Seconds 2
        $process.Refresh()
        if ($process.HasExited) {
            throw "原生进程打开窗口后退出（exit $($process.ExitCode)）。"
        }
        if (-not $process.Responding) {
            throw "原生窗口未响应。"
        }
        if (Test-Path -LiteralPath $guardPath) {
            throw "数据库保护路径被创建：$guardPath"
        }

        Write-Ok "原生窗口已出现：pid=$($process.Id) title='$($window.Title)' handle=$($window.Handle)"
        Write-Host "数据库隔离：RLIVE_DB_PATH=$guardPath（不存在，未读取用户数据库）"
        return [pscustomobject]@{
            ProcessId = $process.Id
            Title = $window.Title
            Handle = $window.Handle
            DbGuard = $guardPath
        }
    } finally {
        if ($process -and -not $process.HasExited) {
            $null = $process.CloseMainWindow()
            if (-not $process.WaitForExit(5000)) {
                Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
                $null = $process.WaitForExit(5000)
            }
        }
        if ($hadGuard) {
            $env:RLIVE_DB_PATH = $previousGuard
        } else {
            Remove-Item Env:\RLIVE_DB_PATH -ErrorAction SilentlyContinue
        }
    }
}

function Invoke-VerifyExisting {
    $packageLog = Get-LatestPackageLog
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $choices = Get-FeatureChoices $packageLog
    $report = Assert-ReleaseRunnerGraph `
        -Choices $choices `
        -PackageLog $packageLog `
        -Stamp $stamp
    $artifacts = Assert-PackageArtifacts
    $window = Invoke-PackagedLaunch $artifacts
    return [pscustomobject]@{
        Release = $report
        Artifacts = $artifacts
        Window = $window
    }
}

function Invoke-DevRun {
    Import-MsvcEnvironment $VcVarsPath
    & (Join-Path $PSScriptRoot "prepare-windows-ffmpeg.ps1") -ProjectRoot $ProjectRoot
    $guardPath = Join-Path $env:TEMP (
        "rlive-nsh-db-guard-" + [guid]::NewGuid().ToString("N") + "\rlive.db"
    )
    $hadGuard = Test-Path Env:\RLIVE_DB_PATH
    $previousGuard = $env:RLIVE_DB_PATH
    try {
        $env:RLIVE_DB_PATH = $guardPath
        Write-Step "nsh run --target windows"
        Write-Host "数据库隔离：RLIVE_DB_PATH=$guardPath（不存在，未读取用户数据库）"
        & $NshPath run $NativeDir --target windows
        if ($LASTEXITCODE -ne 0) {
            throw "nsh run 失败（exit $LASTEXITCODE）。"
        }
    } finally {
        if ($hadGuard) {
            $env:RLIVE_DB_PATH = $previousGuard
        } else {
            Remove-Item Env:\RLIVE_DB_PATH -ErrorAction SilentlyContinue
        }
    }
}

$ProjectRoot = Resolve-FullPath $ProjectRoot (Get-Location).Path
$NativeDir = $ProjectRoot
$ManifestPath = Join-Path $NativeDir "nsh.json"
if (-not (Test-Path -LiteralPath $ManifestPath -PathType Leaf)) {
    throw "找不到项目清单：$ManifestPath"
}

$NshPath = Resolve-NshPath $NshPath
$nshVersion = Get-NshVersion $NshPath
if ($nshVersion -notmatch '^nsh 0\.12\.0(?:\s|$)') {
    throw "需要 NSH 0.12.0，当前为 $nshVersion。请指定 -NshPath 或更新 PATH。"
}
$OutDir = if ($OutDir) {
    Resolve-FullPath $OutDir $NativeDir
} else {
    Join-Path $NativeDir ".nsh\out"
}
$EvidenceDir = if ($EvidenceDir) {
    Resolve-FullPath $EvidenceDir $NativeDir
} else {
    Join-Path $NativeDir ".nsh\nsh-windows"
}
New-Item -ItemType Directory -Force -Path $EvidenceDir | Out-Null

$env:NO_COLOR = "1"
$env:CARGO_TERM_COLOR = "never"

Write-Host "Mode:         $Mode"
Write-Host "ProjectRoot:  $ProjectRoot"
Write-Host "NativeDir:    $NativeDir"
Write-Host "NshPath:      $NshPath"
Write-Host "OutDir:       $OutDir"
Write-Host "EvidenceDir:  $EvidenceDir"
Write-Host "NSH:          $nshVersion"

if ($Mode -ne 'Verify') {
    & (Join-Path $PSScriptRoot 'prepare-windows-video.ps1') -ProjectRoot $ProjectRoot
}

switch ($Mode) {
    "Run" {
        Invoke-DevRun
    }
    "Package" {
        $null = Invoke-PackageBuild
        $null = Assert-PackageArtifacts
    }
    "Verify" {
        $result = Invoke-VerifyExisting
        Write-Step "verification complete"
        Write-Ok "窗口：$($result.Window.ProcessId) $($result.Window.Title)"
    }
    "All" {
        $report = Invoke-PackageBuild
        $artifacts = Assert-PackageArtifacts
        $window = Invoke-PackagedLaunch $artifacts
        Write-Step "verification complete"
        Write-Ok "release runner：$($report.runnerPackage)"
        Write-Ok "feature：$($report.keptFeatures -join ', ')"
        Write-Ok "原生窗口：pid=$($window.ProcessId) title=$($window.Title)"
    }
}
