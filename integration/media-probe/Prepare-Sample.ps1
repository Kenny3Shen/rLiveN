#Requires -Version 7.0

param([string] $Ffmpeg = 'ffmpeg')

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw '请在 Windows PowerShell 7 中执行此脚本。' }

$ffmpegCommand = Get-Command $Ffmpeg -CommandType Application -ErrorAction SilentlyContinue
if (-not $ffmpegCommand) { throw '请先安装带 libx264 的 FFmpeg，加入 PATH 或通过 -Ffmpeg 指定路径。' }

$outputPath = Join-Path $PSScriptRoot 'sample.mp4'
& $ffmpegCommand.Source -hide_banner -loglevel error -y `
    -f lavfi -i 'testsrc2=size=640x360:rate=30:duration=16' `
    -f lavfi -i 'sine=frequency=440:sample_rate=48000:duration=16' `
    -c:v libx264 -preset fast -profile:v main -pix_fmt yuv420p -g 60 `
    -c:a aac -af 'volume=0.2' -movflags +faststart -shortest $outputPath
if ($LASTEXITCODE -ne 0) { throw "生成样片失败（FFmpeg $LASTEXITCODE）。" }
Write-Output "已生成 $outputPath"
