#Requires -Version 7.0
<#
从 live-native-video 的 UIA 矩形中心取 16x9 栅格。只读目标 HWND，不保存帧。
State 独享；仅 valid + comparable 时 changed 有效，black/unavailable/几何重置不当作冻结。
首次调用惰性加载 C#。
#>
function Get-LiveVideoFrameSample {
    [CmdletBinding()]
    param(
        [AllowNull()] [System.Diagnostics.Process] $App,
        [AllowNull()] [object] $Bounds,
        [Parameter(Mandatory)] [hashtable] $State
    )
    $now = [DateTimeOffset]::UtcNow
    $State['samples'] = [int]$State['samples'] + 1
    $status = 'unavailable'; $reason = 'unknown'
    $valid = $false; $comparable = $false; $changeKnown = $false
    $changed = $false; $blackFrame = $false; $comparisonReset = $true
    $meanLuma = $null; $lumaDelta = $null; $meanAbsDelta = $null
    $changedCellRatio = $null; $windowDpi = $null
    if (!$IsWindows) {
        $reason = 'not_windows'
    } elseif ($null -eq $App) {
        $reason = 'app_missing'
    } else {
        try {
            $App.Refresh()
            if ($App.HasExited) { $status = 'app_exited'; $reason = 'app_exited' }
        } catch { $reason = 'app_unavailable' }
    }
    if ($reason -eq 'unknown') {
        $handle = [IntPtr]$App.MainWindowHandle
        if ($handle -eq [IntPtr]::Zero) {
            $reason = 'window_missing'
        } else {
            try {
                if (!('LiveVideoFrameWin32' -as [type])) {
                    $null = Add-Type -AssemblyName System.Drawing
                    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)]
public struct LiveVideoFrameRect { public int Left, Top, Right, Bottom; }
public static class LiveVideoFrameWin32 {
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool GetWindowRect(IntPtr hWnd, out LiveVideoFrameRect rect);
    [DllImport("user32.dll", SetLastError = true)] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr hWnd);
    [DllImport("user32.dll")]
    private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint message,
        UIntPtr wParam, IntPtr lParam, uint flags, uint timeout, out UIntPtr result);
    public static bool IsHung(IntPtr hWnd) {
        UIntPtr result;
        return SendMessageTimeout(hWnd, 0, UIntPtr.Zero, IntPtr.Zero, 3, 100, out result) == IntPtr.Zero;
    }
    public static IntPtr SetPerMonitorDpi() {
        try { return SetThreadDpiAwarenessContext(new IntPtr(-4)); }
        catch { return IntPtr.Zero; }
    }
    public static void RestoreDpi(IntPtr previous) {
        if (previous == IntPtr.Zero) { return; }
        try { SetThreadDpiAwarenessContext(previous); } catch { }
    }
}
'@
                }
                if ([LiveVideoFrameWin32]::IsHung($handle)) {
                    $reason = 'window_hung'
                } elseif (![LiveVideoFrameWin32]::IsWindowVisible($handle)) {
                    $status = 'hidden'; $reason = 'window_hidden'
                } elseif ([LiveVideoFrameWin32]::IsIconic($handle)) {
                    $status = 'minimized'; $reason = 'window_minimized'
                } elseif ($null -eq $Bounds) {
                    $status = 'invalid_bounds'; $reason = 'bounds_missing'
                } else {
                    $left = [double]$Bounds.X; $top = [double]$Bounds.Y
                    $boundsWidth = [double]$Bounds.Width
                    $boundsHeight = [double]$Bounds.Height
                    $previousDpi = [LiveVideoFrameWin32]::SetPerMonitorDpi()
                    $bitmap = $null
                    try {
                        $windowRect = [LiveVideoFrameRect]::new()
                        if (![LiveVideoFrameWin32]::GetWindowRect($handle, [ref]$windowRect)) {
                            throw 'GetWindowRect failed'
                        }
                        $windowWidth = $windowRect.Right - $windowRect.Left
                        $windowHeight = $windowRect.Bottom - $windowRect.Top
                        $windowDpi = [LiveVideoFrameWin32]::GetDpiForWindow($handle)
                        if ($windowDpi -eq 0) { $windowDpi = 96 }
                        $cropWidth = [int]($boundsWidth / 2)
                        $cropHeight = [int]($boundsHeight / 2)
                        $cropLeft = [int][Math]::Round(
                            $left + ($boundsWidth - $cropWidth) / 2 - $windowRect.Left)
                        $cropTop = [int][Math]::Round(
                            $top + ($boundsHeight - $cropHeight) / 2 - $windowRect.Top)
                        if (![double]::IsFinite($left) -or ![double]::IsFinite($top) -or
                            ![double]::IsFinite($boundsWidth) -or ![double]::IsFinite($boundsHeight) -or
                            $cropWidth -lt 8 -or $cropHeight -lt 8 -or $cropLeft -lt 0 -or
                            $cropTop -lt 0 -or $cropLeft + $cropWidth -gt $windowWidth -or
                            $cropTop + $cropHeight -gt $windowHeight) {
                            $status = 'invalid_bounds'
                            $reason = 'bounds_outside_window'
                        } else {
                            $bitmap = [System.Drawing.Bitmap]::new($windowWidth, $windowHeight)
                            $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
                            try {
                                $hdc = $graphics.GetHdc()
                                try {
                                    $printed = [LiveVideoFrameWin32]::PrintWindow($handle, $hdc, 2)
                                } finally { $graphics.ReleaseHdc($hdc) }
                            } finally { $graphics.Dispose() }
                            if (!$printed) {
                                $reason = 'printwindow_failed'
                            } else {
                                $luma = [double[]]::new(144)
                                $lumaSum = 0.0; $maxLuma = 0.0
                                for ($row = 0; $row -lt 9; $row++) {
                                    $y = $cropTop + [int](($row + 0.5) * $cropHeight / 9)
                                    for ($column = 0; $column -lt 16; $column++) {
                                        $x = $cropLeft + [int](
                                            ($column + 0.5) * $cropWidth / 16)
                                        $pixel = $bitmap.GetPixel($x, $y)
                                        $value = (
                                            (299 * $pixel.R) + (587 * $pixel.G) +
                                            (114 * $pixel.B)) / 255000.0
                                        $luma[($row * 16) + $column] = $value
                                        $lumaSum += $value
                                        if ($value -gt $maxLuma) { $maxLuma = $value }
                                    }
                                }
                                $meanLuma = $lumaSum / 144
                                if ($meanLuma -le 0.02 -and $maxLuma -le 0.04) {
                                    $status = 'black'; $reason = 'black_frame'
                                    $blackFrame = $true
                                } else {
                                    $status = 'valid'; $reason = $null; $valid = $true
                                    $geometry = '{0}x{1}|{2}x{3}|{4},{5}|{6}' -f
                                        $windowWidth, $windowHeight, $cropWidth, $cropHeight, $cropLeft, $cropTop, $windowDpi
                                    if ($null -ne $State['last_frame'] -and $State['geometry'] -eq $geometry) {
                                        $previous = [double[]]$State['last_frame']
                                        $differenceSum = 0.0; $changedCells = 0
                                        for ($index = 0; $index -lt 144; $index++) {
                                            $difference = [Math]::Abs(
                                                $luma[$index] - $previous[$index])
                                            $differenceSum += $difference
                                            if ($difference -ge 0.05) { $changedCells++ }
                                        }
                                        $meanAbsDelta = $differenceSum / 144
                                        $changedCellRatio = $changedCells / 144
                                        $lumaDelta = $meanLuma - [double]$State['last_mean']
                                        $comparable = $true; $changeKnown = $true
                                        $comparisonReset = $false
                                        $changed = (
                                            $meanAbsDelta -ge 0.01 -or
                                            $changedCellRatio -ge 0.04
                                        )
                                        if ($changed) {
                                            $State['changed_samples'] =
                                                [int]$State['changed_samples'] + 1
                                        }
                                    }
                                    $State['last_frame'] = $luma
                                    $State['geometry'] = $geometry
                                    $State['last_mean'] = $meanLuma
                                }
                            }
                        }
                    } catch {
                        $status = 'unavailable'; $reason = 'capture_failed'
                    } finally {
                        if ($null -ne $bitmap) { $bitmap.Dispose() }
                        [LiveVideoFrameWin32]::RestoreDpi($previousDpi)
                    }
                }
            } catch {
                $status = 'unavailable'; $reason = 'native_unavailable'
            }
        }
    }

    if ($valid) {
        $State['valid_samples'] = [int]$State['valid_samples'] + 1
    } else {
        $State['invalid_samples'] = [int]$State['invalid_samples'] + 1
        $State['last_frame'] = $null; $State['geometry'] = $null
        $State['last_mean'] = $null
    }
    return [pscustomobject][ordered]@{
        status = $status; reason = $reason; valid = $valid; comparable = $comparable
        change_known = $changeKnown; changed = $changed; black_frame = $blackFrame
        comparison_reset = $comparisonReset; mean_luma = $meanLuma; luma_delta = $lumaDelta
        mean_abs_delta = $meanAbsDelta; changed_cell_ratio = $changedCellRatio; window_dpi = $windowDpi
        samples = [int]$State['samples']; valid_samples = [int]$State['valid_samples']
        invalid_samples = [int]$State['invalid_samples']; changed_samples = [int]$State['changed_samples']
        sampled_utc = $now.ToString('o')
    }
}
