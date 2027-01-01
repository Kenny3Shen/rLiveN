#Requires -Version 7.0
param([string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot))

$ErrorActionPreference = 'Stop'
$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path
$version = '0.12.0'
$package = "nsh-platform-windows-$version"
$checksum = '1ba6316a03aa265f45ab4ef35658fe46be754edc5aa74b6f119153bfd07584ce'
$patch = Join-Path $ProjectRoot '.cargo/nsh-video.patch'
$config = Join-Path $ProjectRoot '.cargo/config.toml'
$relative = ".nsh/$package"
$backend = Join-Path $ProjectRoot $relative
$override = 'paths = ["' + $relative + '"]'
$manifest = Get-Content (Join-Path $ProjectRoot 'ext/rlive-native/Cargo.toml')
if ($manifest -notcontains ('nsh-core = "=' + $version + '"')) {
    throw 'NSH 版本已变化，请先复查 Windows 后台视频补丁。'
}
$hasConfig = Test-Path -LiteralPath $config
if ($hasConfig -and ([string](Get-Content -Raw $config)).Trim() -ne $override) {
    throw "已有自定义 Cargo 配置，未覆盖：$config。请检查 Windows 视频路径：$override"
}

& (Join-Path $PSScriptRoot 'prepare-windows-mpv.ps1')

$stamp = Join-Path $backend '.rlive-video'
$revision = (Get-FileHash -LiteralPath $patch).Hash
$needsPatch = !(Test-Path $stamp) -or ([string](Get-Content -Raw $stamp)).Trim() -ne $revision
if (!$needsPatch -and $hasConfig) { return }

$cache = Join-Path $ProjectRoot '.nsh/rust/.built'
if (Test-Path -LiteralPath $cache -PathType Container) {
    Get-ChildItem -LiteralPath $cache -File -Filter 'build---manifest-path--p-nsh-app-rlive-native-windows-host*.json' |
        Remove-Item -Force
}
if ($needsPatch) {
    $archive = Join-Path $ProjectRoot ".nsh/$package.crate"
    New-Item -ItemType Directory -Force (Split-Path $archive) | Out-Null
    if (!(Test-Path $archive)) {
        Invoke-WebRequest "https://static.crates.io/crates/nsh-platform-windows/$package.crate" -OutFile $archive
    }
    if ((Get-FileHash -LiteralPath $archive).Hash -ne $checksum) {
        throw "NSH 源码与锁定版本不符，请删除后重试：$archive"
    }
    $stage = ".nsh/video-$([guid]::NewGuid().ToString('N'))"
    $temp = Join-Path $ProjectRoot $stage
    New-Item -ItemType Directory $temp | Out-Null
    try {
        tar.exe -xzf $archive -C $temp --strip-components 1
        if ($LASTEXITCODE) { throw '解压 NSH Windows 源码失败。' }
        git -C $ProjectRoot -c core.autocrlf=false apply "--directory=$stage" $patch
        if ($LASTEXITCODE) { throw '应用 Windows 后台视频补丁失败。' }
        if (Test-Path $backend) {
            if (!(Test-Path $stamp)) { throw "不覆盖非托管目录：$backend" }
            Remove-Item -Recurse -Force $backend
        }
        Move-Item $temp $backend
        Set-Content $stamp $revision
    } finally {
        if (Test-Path $temp) { Remove-Item -Recurse -Force $temp }
    }
}
if (!$hasConfig) { Set-Content $config $override }
