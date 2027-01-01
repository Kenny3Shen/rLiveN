#Requires -Version 7.0
param([string]$StageDestination)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$version = '0.42.0'
$build = Join-Path $env:LOCALAPPDATA 'rLiveN\build'
$root = Join-Path $build "libmpv-$version"
$release = "https://github.com/mpv-player/mpv/releases/download/v$version"
$url = "$release/libmpv-v$version-x86_64-w64-mingw32-lgpl.zip"
$archive = "$root.zip"
$dll = Join-Path $root 'libmpv-2.dll'
$dllHash = '94fb87247732c59915cd59808bc582e843a71c22214b7b6c1e5563aa8149cef4'

function Get-VerifiedFile([string]$Uri, [string]$Path, [string]$Hash) {
    if ((Test-Path -LiteralPath $Path -PathType Leaf) -and (Get-FileHash -LiteralPath $Path).Hash -eq $Hash) { return }
    $temporary = "$Path.$([guid]::NewGuid().ToString('N')).tmp"
    try {
        Invoke-WebRequest -Uri $Uri -OutFile $temporary
        if ((Get-FileHash -LiteralPath $temporary).Hash -ne $Hash) {
            throw "下载的 libmpv 依赖与锁定版本不符：$Uri"
        }
        Move-Item -LiteralPath $temporary -Destination $Path -Force
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    }
}

New-Item -ItemType Directory -Path $root -Force | Out-Null
$needsDll = !(Test-Path -LiteralPath $dll -PathType Leaf) -or (Get-FileHash -LiteralPath $dll).Hash -ne $dllHash
if ($needsDll -or $StageDestination) {
    Get-VerifiedFile $url $archive '8e5f77430efc53ef175804ba6618527e3af0448a0dcabf04d3cc72659d1a6fce'
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        if ($needsDll) {
            [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry('libmpv-2.dll'), $dll, $true)
            if ((Get-FileHash -LiteralPath $dll).Hash -ne $dllHash) { throw 'libmpv-2.dll 与锁定版本不符。' }
        }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry('LICENSE.LGPL'), (Join-Path $root 'libmpv-LICENSE.txt'), $true)
    } finally {
        $zip.Dispose()
    }
}
Write-Host "libmpv $version (Windows x64 LGPL): $dll"
if (!$StageDestination) { return }

Get-VerifiedFile 'https://www.gnu.org/licenses/lgpl-3.0.txt' (Join-Path $root 'libmpv-LGPL-3.0.txt') 'e3a994d82e644b03a792a930f574002658412f62407f5fee083f2555c5f23118'
Get-VerifiedFile 'https://www.gnu.org/licenses/gpl-3.0.txt' (Join-Path $root 'libmpv-GPL-3.0.txt') '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986'
@"
rLiveN 通过动态链接使用 mpv 项目提供的 Windows x64 libmpv $version，未修改该库。
上游将此二进制构建标为 LGPLv3。随附 libmpv-LGPL-3.0.txt、libmpv-GPL-3.0.txt
及上游归档内的 LICENSE.LGPL（libmpv-LICENSE.txt）。
可将程序目录中的 libmpv-2.dll 替换为接口兼容的构建，亦可为调试对库的修改进行逆向工程。
发行文件：$url
源代码及构建脚本：https://github.com/mpv-player/mpv/tree/v$version
构建依赖：https://github.com/BtbN/FFmpeg-Builds
"@ | Set-Content -LiteralPath (Join-Path $root 'libmpv-README.txt') -Encoding utf8
New-Item -ItemType Directory -Path $StageDestination -Force | Out-Null
foreach ($name in @('libmpv-2.dll', 'libmpv-LICENSE.txt', 'libmpv-LGPL-3.0.txt', 'libmpv-GPL-3.0.txt', 'libmpv-README.txt')) {
    Copy-Item -LiteralPath (Join-Path $root $name) -Destination $StageDestination -Force
}
