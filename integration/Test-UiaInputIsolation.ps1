#Requires -Version 7.0
[CmdletBinding()]
param(
    [string] $Exe,
    [switch] $CheckCursor,
    [switch] $DebugBackground,
    [switch] $Attach,
    [int] $ProcessId,
    [int] $WaitSeconds = 180,
    [uri] $MediaUrl,
    [switch] $CheckRecordingReplay,
    [ValidateSet('mp4','flv','ts')][string] $RecordingFormat = 'mp4',
    [string] $RecordingAudioPython,
    [ValidatePattern('^[1-9][0-9]{0,15}$')][string] $BilibiliRoomId,
    [ValidateSet('TS', 'fMP4')][string] $BilibiliHlsFormat,
    [ValidatePattern('^https://(www\.(douyu|huya)\.com/\d+|live\.acfun\.cn/live/\d+|live\.douyin\.com/\d+|www\.twitch\.tv/[a-zA-Z0-9_]+|www\.youtube\.com/watch\?v=[\w-]{11})$')][string] $LiveRoomUrl,
    [switch] $ExpectRelay,
    [switch] $MonitorHostFocus,
    [switch] $LiveLowQuality,
    [switch] $ObserveRecovery,
    [Alias('LiveObserveSeconds')][ValidateRange(5, 86400)][int] $BilibiliObserveSeconds = 5,
    [Alias('LiveProxyOff')][switch] $BilibiliProxyOff,
    [switch] $CheckBilibiliFallback,
    [Alias('LiveSwitchLine')][string[]] $BilibiliSwitchLine,
    [ValidateRange(1, 65535)][int] $BilibiliRecoveryProxyPort
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$useDebugBackground = $DebugBackground -or (!$Exe -and !$Attach -and $ProcessId -le 0)
if ($useDebugBackground -and ($Attach -or $ProcessId -gt 0)) {
    throw '-DebugBackground 不能与 -Attach 或 -ProcessId 同时使用。'
}
if ($MediaUrl -and (!$useDebugBackground -or !$MediaUrl.IsAbsoluteUri -or
    $MediaUrl.Scheme -ne 'http' -or $MediaUrl.Host -ne '127.0.0.1' -or $MediaUrl.UserInfo)) {
    throw '-MediaUrl 仅支持后台 Debug 宿主和本机 http://127.0.0.1 地址。'
}
$liveProbe = $BilibiliRoomId -or $LiveRoomUrl
if ($LiveRoomUrl -and ($BilibiliRoomId -or !$useDebugBackground -or $MediaUrl -or $CheckRecordingReplay)) {
    throw '-LiveRoomUrl 仅用于单独验证后台 Debug 宿主的 libmpv 直播播放。'
}
if ($ExpectRelay -and !$LiveRoomUrl) { throw '-ExpectRelay 需要 -LiveRoomUrl。' }
if ($ObserveRecovery -and (!$LiveRoomUrl -or $ExpectRelay)) { throw '-ObserveRecovery 需要从 -LiveRoomUrl 直连开始。' }
if ($MonitorHostFocus -and !$liveProbe) { throw '后台焦点观测需要 -BilibiliRoomId 或 -LiveRoomUrl。' }
if ($LiveLowQuality -and !$liveProbe) { throw '低画质选项需要 -BilibiliRoomId 或 -LiveRoomUrl。' }
if ($BilibiliRoomId -and (!$useDebugBackground -or $MediaUrl)) {
    throw '-BilibiliRoomId 仅用于后台 Debug 宿主，不能与 -MediaUrl 同时使用。'
}
if ($RecordingAudioPython) {
    if (!$CheckRecordingReplay) { throw '-RecordingAudioPython 需配合 -CheckRecordingReplay 使用。' }
    $RecordingAudioPython = (Get-Command $RecordingAudioPython -CommandType Application).Source
}
if ($CheckRecordingReplay) {
    if (!$useDebugBackground -or $MediaUrl -or $BilibiliRoomId) {
        throw '-CheckRecordingReplay 仅用于后台 Debug 宿主的 libmpv，不能与其他媒体检查同时使用。'
    }
    $samplePath = Join-Path $PSScriptRoot 'media-probe/sample.mp4'
    if (!(Test-Path -LiteralPath $samplePath -PathType Leaf)) { throw '请先运行 integration/media-probe/Prepare-Sample.ps1。' }
}
if ($BilibiliSwitchLine -and (!$liveProbe -or $ExpectRelay -or $ObserveRecovery)) {
    throw '手动切线检查需指定单个直播间并启用 libmpv 直连。'
}
if (($CheckBilibiliFallback -or $BilibiliHlsFormat) -and !$BilibiliRoomId) {
    throw '检查 B 站直连格式或回退需指定 -BilibiliRoomId 且启用 libmpv。'
}
if (($BilibiliProxyOff -or $PSBoundParameters.ContainsKey('BilibiliObserveSeconds')) -and !$liveProbe) {
    throw '关闭代理或指定观测时长需指定 -BilibiliRoomId 或 -LiveRoomUrl。'
}
if ($CheckBilibiliFallback -and $BilibiliHlsFormat) {
    throw '逐级回退检查需要自动选线，不能指定 HLS 格式。'
}
if ($BilibiliSwitchLine -and $CheckBilibiliFallback) {
    throw '手动切线或刷新不能同时启用逐级回退检查。'
}
if ($CheckBilibiliFallback -and !$BilibiliRecoveryProxyPort) {
    throw '逐级回退检查需要 -BilibiliRecoveryProxyPort。正常刷新请用 -LiveSwitchLine 刷新播放。'
}
if ($BilibiliRecoveryProxyPort -and (!$CheckBilibiliFallback -or $BilibiliProxyOff)) {
    throw '断网恢复检查需要 -CheckBilibiliFallback 且不能关闭代理。'
}
if (!$useDebugBackground) {
    if (!$Exe) {
        $Exe = Join-Path $repo '.nsh\out\rLiveN\rLiveN.exe'
    }
    if (!(Test-Path -LiteralPath $Exe -PathType Leaf)) {
        throw "找不到 Windows 应用：$Exe。请先准备 CI 发布包或指定 -Exe。"
    }
}

if (-not ('RliveUiaIsolationNative' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

[StructLayout(LayoutKind.Sequential)]
public struct RliveUiaPoint {
    public int X;
    public int Y;
}

[StructLayout(LayoutKind.Sequential)]
public struct RliveUiaRect {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
}

[StructLayout(LayoutKind.Sequential)]
public struct RliveGuiThreadInfo {
    public uint Size;
    public uint Flags;
    public IntPtr ActiveWindow;
    public IntPtr FocusWindow;
    public IntPtr CaptureWindow;
    public IntPtr MenuOwnerWindow;
    public IntPtr MoveSizeWindow;
    public IntPtr CaretWindow;
    public RliveUiaRect CaretRect;
}

public static class RliveUiaIsolationNative {
    [DllImport("user32.dll", EntryPoint="GetWindowLongW", SetLastError=true)]
    private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll", EntryPoint="SetWindowLongW", SetLastError=true)]
    private static extern int SetWindowLong(IntPtr window, int index, int value);
    public static void PreventActivation(IntPtr window) {
        const int extendedStyle = -20, noActivate = 0x08000000, toolWindow = 0x80;
        SetWindowLong(window, extendedStyle, GetWindowLong(window, extendedStyle) | noActivate | toolWindow);
        if ((GetWindowLong(window, extendedStyle) & noActivate) == 0)
            throw new InvalidOperationException("无法阻止测试窗口激活");
    }
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out RliveUiaPoint point);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("user32.dll")]
    public static extern bool GetGUIThreadInfo(uint threadId, ref RliveGuiThreadInfo info);
}

public sealed class RliveRawUia : IDisposable {
    private static readonly Guid ClsidCuiaAutomation8 = new Guid("e22ad333-b25f-460c-83d0-0581107395c9");
    private static readonly Guid IidUiaAutomation2 = new Guid("34723aff-0c9d-49d0-9896-7ab52df8cd8a");
    private const uint ClsctxInprocServer = 1;
    private const int RpcChangedMode = unchecked((int)0x80010106);
    private const int TreeScopeDescendants = 4;
    private const int PropertyName = 30005;
    private const int PropertyAutomationId = 30011;
    private const int PatternInvoke = 10000;
    private const int PatternValue = 10002;
    private const int PatternRangeValue = 10003;
    private const int SlotRelease = 2;
    private const int SlotInvoke = 3;
    private const int SlotSetValue = 3;
    private const int SlotGetCurrentValue = 4;
    private const int SlotFindFirst = 5;
    private const int SlotElementFromHandle = 6;
    private const int SlotGetCurrentPattern = 16;
    private const int SlotCreatePropertyCondition = 23;
    private const int SlotCurrentName = 23;
    private const int SlotCurrentIsEnabled = 28;
    private const int SlotCurrentBoundingRectangle = 43;
    private const int SlotGetAutoSetFocus = 58;
    private const int SlotSetAutoSetFocus = 59;

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int ElementFromHandleDelegate(IntPtr self, IntPtr hwnd, out IntPtr element);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CreatePropertyConditionDelegate(IntPtr self, int propertyId, IntPtr value, out IntPtr condition);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int FindFirstDelegate(IntPtr self, int scope, IntPtr condition, out IntPtr element);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetCurrentPatternDelegate(IntPtr self, int patternId, out IntPtr pattern);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetBoolDelegate(IntPtr self, out int value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetRectDelegate(IntPtr self, out RliveUiaRect value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetBstrDelegate(IntPtr self, out IntPtr value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int SetAutoSetFocusDelegate(IntPtr self, int value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int InvokeDelegate(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int SetValueDelegate(IntPtr self, IntPtr value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetDoubleDelegate(IntPtr self, out double value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int SetDoubleDelegate(IntPtr self, double value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int ReleaseDelegate(IntPtr self);

    [DllImport("ole32.dll")]
    private static extern int CoInitializeEx(IntPtr reserved, uint coinit);

    [DllImport("ole32.dll")]
    private static extern void CoUninitialize();

    [DllImport("ole32.dll")]
    private static extern int CoCreateInstance(
        ref Guid clsid,
        IntPtr outer,
        uint context,
        ref Guid iid,
        out IntPtr instance
    );

    [DllImport("oleaut32.dll")]
    private static extern int VariantClear(IntPtr variant);

    private IntPtr automation_;
    private bool ownsCom_;
    private bool defaultAutoSetFocus_;

    public bool DefaultAutoSetFocus {
        get { return defaultAutoSetFocus_; }
    }

    public RliveRawUia() {
        int initialize = CoInitializeEx(IntPtr.Zero, 0);
        if (initialize < 0 && initialize != RpcChangedMode) {
            Marshal.ThrowExceptionForHR(initialize);
        }
        ownsCom_ = initialize >= 0;
        try {
            Guid clsid = ClsidCuiaAutomation8;
            Guid iid = IidUiaAutomation2;
            int created = CoCreateInstance(ref clsid, IntPtr.Zero, ClsctxInprocServer, ref iid, out automation_);
            Marshal.ThrowExceptionForHR(created);
            int before;
            Check(Function<GetBoolDelegate>(automation_, SlotGetAutoSetFocus)(automation_, out before));
            defaultAutoSetFocus_ = before != 0;
            Check(Function<SetAutoSetFocusDelegate>(automation_, SlotSetAutoSetFocus)(automation_, 0));
            int after;
            Check(Function<GetBoolDelegate>(automation_, SlotGetAutoSetFocus)(automation_, out after));
            if (after != 0) {
                throw new InvalidOperationException("UIAutomation2.AutoSetFocus 关闭后仍为 true");
            }
        } catch {
            Dispose();
            throw;
        }
    }

    public IntPtr ElementFromHandle(IntPtr hwnd) {
        IntPtr element;
        Check(Function<ElementFromHandleDelegate>(automation_, SlotElementFromHandle)(automation_, hwnd, out element));
        return element;
    }

    public IntPtr FindByAutomationId(IntPtr root, string automationId) {
        return FindByProperty(root, PropertyAutomationId, automationId);
    }

    public IntPtr FindByName(IntPtr root, string name) {
        return FindByProperty(root, PropertyName, name);
    }

    private IntPtr FindByProperty(IntPtr root, int property, string value) {
        int variantSize = IntPtr.Size == 8 ? 24 : 16;
        IntPtr variant = Marshal.AllocHGlobal(variantSize);
        for (int offset = 0; offset < variantSize; offset++) {
            Marshal.WriteByte(variant, offset, 0);
        }
        IntPtr condition = IntPtr.Zero;
        try {
            Marshal.GetNativeVariantForObject(value, variant);
            Check(Function<CreatePropertyConditionDelegate>(automation_, SlotCreatePropertyCondition)(
                automation_,
                property,
                variant,
                out condition
            ));
            IntPtr element;
            Check(Function<FindFirstDelegate>(root, SlotFindFirst)(
                root,
                TreeScopeDescendants,
                condition,
                out element
            ));
            return element;
        } finally {
            if (condition != IntPtr.Zero) {
                Release(condition);
            }
            VariantClear(variant);
            Marshal.FreeHGlobal(variant);
        }
    }

    public string Name(IntPtr element) {
        Check(Function<GetBstrDelegate>(element, SlotCurrentName)(element, out IntPtr name));
        try {
            return name == IntPtr.Zero ? "" : Marshal.PtrToStringBSTR(name);
        } finally {
            if (name != IntPtr.Zero) Marshal.FreeBSTR(name);
        }
    }

    public bool IsEnabled(IntPtr element) {
        int enabled;
        Check(Function<GetBoolDelegate>(element, SlotCurrentIsEnabled)(element, out enabled));
        return enabled != 0;
    }

    public RliveUiaRect Bounds(IntPtr element) {
        Check(Function<GetRectDelegate>(element, SlotCurrentBoundingRectangle)(element, out RliveUiaRect value));
        return value;
    }

    public void Invoke(IntPtr element) {
        IntPtr pattern = GetPattern(element, PatternInvoke);
        try {
            Check(Function<InvokeDelegate>(pattern, SlotInvoke)(pattern));
        } finally {
            Release(pattern);
        }
    }

    public void SetValue(IntPtr element, string value) {
        IntPtr pattern = GetPattern(element, PatternValue);
        IntPtr text = Marshal.StringToCoTaskMemUni(value);
        try {
            Check(Function<SetValueDelegate>(pattern, SlotSetValue)(pattern, text));
        } finally {
            Marshal.FreeCoTaskMem(text);
            Release(pattern);
        }
    }

    public string GetValue(IntPtr element) {
        IntPtr pattern = GetPattern(element, PatternValue);
        IntPtr value = IntPtr.Zero;
        try {
            Check(Function<GetBstrDelegate>(pattern, SlotGetCurrentValue)(pattern, out value));
            return Marshal.PtrToStringBSTR(value);
        } finally {
            if (value != IntPtr.Zero) {
                Marshal.FreeBSTR(value);
            }
            Release(pattern);
        }
    }

    public double GetRangeValue(IntPtr element) {
        IntPtr pattern = GetPattern(element, PatternRangeValue);
        try {
            Check(Function<GetDoubleDelegate>(pattern, SlotGetCurrentValue)(pattern, out double value));
            return value;
        } finally {
            Release(pattern);
        }
    }

    public void SetRangeValue(IntPtr element, double value) {
        IntPtr pattern = GetPattern(element, PatternRangeValue);
        try {
            Check(Function<SetDoubleDelegate>(pattern, SlotSetValue)(pattern, value));
        } finally {
            Release(pattern);
        }
    }

    public void Release(IntPtr unknown) {
        if (unknown != IntPtr.Zero) {
            Function<ReleaseDelegate>(unknown, SlotRelease)(unknown);
        }
    }

    public void Dispose() {
        if (automation_ != IntPtr.Zero) {
            Release(automation_);
            automation_ = IntPtr.Zero;
        }
        if (ownsCom_) {
            CoUninitialize();
            ownsCom_ = false;
        }
    }

    private IntPtr GetPattern(IntPtr element, int patternId) {
        IntPtr pattern;
        Check(Function<GetCurrentPatternDelegate>(element, SlotGetCurrentPattern)(element, patternId, out pattern));
        if (pattern == IntPtr.Zero) {
            throw new InvalidOperationException("控件不提供所需 UI Automation Pattern");
        }
        return pattern;
    }

    private static T Function<T>(IntPtr instance, int slot) where T : class {
        IntPtr vtable = Marshal.ReadIntPtr(instance);
        IntPtr address = Marshal.ReadIntPtr(vtable, slot * IntPtr.Size);
        return Marshal.GetDelegateForFunctionPointer<T>(address);
    }

    private static void Check(int result) {
        if (result < 0) {
            throw new COMException("UIA COM 调用失败：0x" + result.ToString("X8"), result);
        }
    }
}
'@
}

if ($BilibiliRecoveryProxyPort -and !('RliveTestConnection' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;

public sealed class RliveTestConnection : IDisposable {
    readonly TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
    readonly int upstreamPort;
    volatile CancellationTokenSource online = new CancellationTokenSource();
    public int Port => ((IPEndPoint)listener.LocalEndpoint).Port;

    public RliveTestConnection(int port) {
        upstreamPort = port;
        listener.Start();
        _ = Listen();
    }

    async Task Listen() {
        try {
            while (true) {
                var client = await listener.AcceptTcpClientAsync().ConfigureAwait(false);
                _ = Forward(client, online.Token);
            }
        } catch (ObjectDisposedException) {
        } catch (SocketException) {}
    }

    async Task Forward(TcpClient client, CancellationToken connection) {
        using (client)
        using (var proxy = new TcpClient()) {
            if (connection.IsCancellationRequested) return;
            try {
                await proxy.ConnectAsync(IPAddress.Loopback, upstreamPort, connection).ConfigureAwait(false);
                var local = client.GetStream();
                var remote = proxy.GetStream();
                await Task.WhenAny(local.CopyToAsync(remote, connection), remote.CopyToAsync(local, connection))
                    .ConfigureAwait(false);
            } catch (OperationCanceledException) {
            } catch (SocketException) {}
        }
    }

    public void Disconnect() => online.Cancel();
    public void Reconnect() => online = new CancellationTokenSource();
    public void Dispose() {
        listener.Stop();
        Disconnect();
    }
}
'@
}

function Get-ForegroundSnapshot {
    $handle = [RliveUiaIsolationNative]::GetForegroundWindow()
    $point = [RliveUiaPoint]::new()
    $null = [RliveUiaIsolationNative]::GetCursorPos([ref]$point)
    $foregroundProcessId = [uint32]0
    $foregroundThreadId = [RliveUiaIsolationNative]::GetWindowThreadProcessId($handle, [ref]$foregroundProcessId)
    $focusHandle = [IntPtr]::Zero
    if ($foregroundThreadId -ne 0) {
        $info = [RliveGuiThreadInfo]::new()
        $info.Size = [Runtime.InteropServices.Marshal]::SizeOf([type][RliveGuiThreadInfo])
        if ([RliveUiaIsolationNative]::GetGUIThreadInfo($foregroundThreadId, [ref]$info)) {
            $focusHandle = $info.FocusWindow
        }
    }
    return [pscustomobject]@{
        Handle = $handle
        ProcessId = [int]$foregroundProcessId
        FocusHandle = $focusHandle
        X = $point.X
        Y = $point.Y
    }
}

function Test-InputIsolation(
    [pscustomobject] $Baseline,
    [string] $Step,
    [int] $DelayMilliseconds = 150,
    [switch] $Quiet
) {
    if ($DelayMilliseconds -gt 0) { Start-Sleep -Milliseconds $DelayMilliseconds }
    $current = Get-ForegroundSnapshot
    $stamp = [DateTime]::UtcNow.ToString('HH:mm:ss.fff')
    if ($MonitorHostFocus) {
        $focusPid = [uint32]0
        if ($current.FocusHandle -ne [IntPtr]::Zero) {
            $null = [RliveUiaIsolationNative]::GetWindowThreadProcessId($current.FocusHandle, [ref]$focusPid)
        }
        if ($current.ProcessId -eq $script:app.Id -or $focusPid -eq $script:app.Id) {
            throw "步骤「$Step」（UTC $stamp）宿主 PID $($script:app.Id)，前台 PID $($current.ProcessId)，焦点 PID $focusPid。"
        }
        if (!$CheckCursor) { return $true }
    }
    if ($current.Handle -ne $Baseline.Handle) {
        $hostActive = $null -ne $script:app -and $current.ProcessId -eq $script:app.Id
        $script:violations.Add("步骤「$Step」（UTC $stamp）改变了前台窗口：PID $($Baseline.ProcessId) → PID $($current.ProcessId)，宿主位于前台：$hostActive。")
        if (!$Quiet) { Write-Output "  [抢占] $Step（宿主位于前台：$hostActive）" }
        return $false
    }
    if ($current.FocusHandle -ne $Baseline.FocusHandle) {
        $script:violations.Add("步骤「$Step」（UTC $stamp）改变了键盘焦点：窗口 $($Baseline.FocusHandle) → $($current.FocusHandle)。")
        if (!$Quiet) { Write-Output "  [键盘焦点变化] $Step" }
        return $false
    }
    if ($CheckCursor -and ($current.X -ne $Baseline.X -or $current.Y -ne $Baseline.Y)) {
        $script:violations.Add("步骤「$Step」（UTC $stamp）移动了鼠标：($($Baseline.X),$($Baseline.Y)) → ($($current.X),$($current.Y))。")
        if (!$Quiet) { Write-Output "  [移动鼠标] $Step" }
        return $false
    }
    if (!$Quiet) { Write-Output "  [未变化] $Step" }
    return $true
}

function Assert-IsolationNow([pscustomobject] $Baseline, [string] $Step) {
    if ($script:violations.Count -or !(Test-InputIsolation $Baseline $Step 0 -Quiet)) {
        throw "检测到输入隔离变化，已中止「$Step」：$($script:violations[-1])"
    }
}

function Wait-AppWindow([System.Diagnostics.Process] $Process) {
    $deadline = [DateTime]::UtcNow.AddSeconds($WaitSeconds)
    do {
        $Process.Refresh()
        if ($Process.HasExited) {
            throw "应用退出 $($Process.ExitCode)，等待原生主窗口失败。"
        }
        if ($Process.MainWindowHandle -ne [IntPtr]::Zero) {
            return
        }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw '等待应用主窗口超时。'
}

function Find-RunningApp {
    if ($ProcessId -gt 0) {
        $process = Get-Process -Id $ProcessId -ErrorAction Stop
        Wait-AppWindow $process
        return $process
    }
    $matches = @(
        Get-Process |
            Where-Object {
                $_.MainWindowHandle -ne [IntPtr]::Zero -and
                ($_.ProcessName -eq 'rLiveN' -or $_.ProcessName -like 'nsh-app-*-windows-host')
            } |
            Where-Object {
                try { $_.MainWindowTitle -eq 'rLiveN' } catch { $false }
            }
    )
    if ($matches.Count -eq 0) {
        throw '找不到正在运行的 rLiveN 窗口；请先启动 Debug 宿主或指定 -ProcessId。'
    }
    if ($matches.Count -gt 1) {
        $ids = ($matches.Id -join '、')
        throw "找到多个 rLiveN 窗口（PID：$ids）；请用 -ProcessId 指明确认的目标。"
    }
    return $matches[0]
}

function Find-Nsh {
    $candidates = @(
        (Get-Command 'nsh.exe' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1),
        (Join-Path $env:LOCALAPPDATA 'nsh\bin\nsh.exe')
    )
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
            return $candidate
        }
    }
    throw '找不到 Windows 侧 NSH 0.12；请先安装 nsh.exe，或改用 -Attach/-ProcessId。'
}

function Wait-BackgroundHost([string[]] $ProcessName, [int[]] $ExistingIds) {
    $deadline = [DateTime]::UtcNow.AddSeconds($WaitSeconds)
    do {
        $candidate = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
            Where-Object {
                $ExistingIds -notcontains $_.Id -and
                $_.MainWindowHandle -ne [IntPtr]::Zero
            } |
            Select-Object -First 1
        if ($candidate) {
            return $candidate
        }
        if ($script:nshRun -and $script:nshRun.HasExited) {
            $output = if (Test-Path -LiteralPath $script:nshLog) {
                (Get-Content -LiteralPath $script:nshLog -Tail 12) -join "`n"
            } else {
                ''
            }
            throw "nsh run 在 Debug 宿主就绪前退出 $($script:nshRun.ExitCode)。`n$output"
        }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw '等待 nsh run 的 Windows Debug 宿主超时。'
}

function Wait-ExternalForeground([System.Diagnostics.Process] $Process, [switch] $RejectHostForeground) {
    $deadline = [DateTime]::UtcNow.AddSeconds($WaitSeconds)
    $notified = $false
    do {
        $Process.Refresh()
        if ($Process.HasExited) {
            throw "应用退出 $($Process.ExitCode)，等待 UIA 基线窗口失败。"
        }
        $current = Get-ForegroundSnapshot
        if ($current.Handle -ne $Process.MainWindowHandle) {
            return $current
        }
        if ($RejectHostForeground) {
            throw "后台 Debug 宿主抢占了前台（PID $($current.ProcessId)）。"
        }
        if (!$notified) {
            Write-Output 'rLiveN 当前位于前台；请切换到另一个窗口，测试会在前台稳定后继续。'
            $notified = $true
        }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw '等待其他窗口进入前台超时；未开始 UIA 操作。'
}

function Find-Control(
    [string] $value,
    [ValidateSet('AutomationId', 'Name')][string] $property = 'AutomationId',
    [int] $timeout = 20,
    [pscustomobject] $Baseline
) {
    $deadline = [DateTime]::UtcNow.AddSeconds($timeout)
    do {
        if ($Baseline) { Assert-IsolationNow $Baseline "查找控件 $value" }
        $script:app.Refresh()
        if ($script:app.HasExited) {
            throw "应用退出 $($script:app.ExitCode)，等待控件 $value 失败。"
        }
        $ready = [IntPtr]::Zero
        if ($script:app.MainWindowHandle -ne [IntPtr]::Zero) {
            $root = [IntPtr]::Zero
            try {
                $root = $script:uia.ElementFromHandle($script:app.MainWindowHandle)
                $found = if ($property -eq 'Name') { $script:uia.FindByName($root, $value) }
                    else { $script:uia.FindByAutomationId($root, $value) }
                if ($found -ne [IntPtr]::Zero) {
                    if ($script:uia.IsEnabled($found)) {
                        $ready = $found
                    } else {
                        $script:uia.Release($found)
                    }
                }
            } catch {
            } finally {
                if ($root -ne [IntPtr]::Zero) {
                    $script:uia.Release($root)
                }
            }
        }
        if ($Baseline) { Assert-IsolationNow $Baseline "查找控件 $value" }
        if ($ready -ne [IntPtr]::Zero) { return $ready }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "找不到可用控件：$value"
}

function Assert-PlaybackIsolation([pscustomobject] $Baseline, [string] $Step) {
    if ($script:violations.Count) {
        throw "检测到输入隔离变化，已中止播放检查：$($script:violations[-1])"
    }
    $null = Test-InputIsolation $Baseline $Step
    if ($script:violations.Count) {
        throw "检测到输入隔离变化，已中止播放检查：$($script:violations[-1])"
    }
}

function Invoke-PlaybackControl([string] $Id, [pscustomobject] $Baseline, [switch] $ByName) {
    $property = if ($ByName) { 'Name' } else { 'AutomationId' }
    $button = Find-Control $Id -Property $property -Baseline $Baseline
    try {
        Assert-IsolationNow $Baseline "准备操作 $Id"
        $script:uia.Invoke($button)
    } finally { $script:uia.Release($button) }
    Assert-IsolationNow $Baseline "操作 $Id"
    Assert-PlaybackIsolation $Baseline $Id
}

$bilibiliClockPattern = '原生播放器媒体时钟已推进，相对耗时 (?<elapsed>\d+) 毫秒，加载起点 Unix 毫秒 (?<start>\d+)'

function Test-LiveSwitchLines([pscustomobject] $Baseline, [string] $expected) {
    $path = Join-Path $dbDirectory 'nsh-logs/rlive.log'
    $menuOpen = $true
    foreach ($line in $BilibiliSwitchLine) {
        $before = [regex]::Matches((Get-Content -Raw -LiteralPath $path), $bilibiliClockPattern)
        if ($line -eq '刷新播放') {
            if ($menuOpen) { Invoke-PlaybackControl 'live-playback-settings' $Baseline }
            Invoke-PlaybackControl 'live-refresh-playback' $Baseline
        } else {
            $expected = switch -Regex ($line) {
                '^线路\d+ HLS TS$' { 'TS HLS' }
                '^线路\d+ HLS fMP4$' { 'fMP4 HLS' }
                '^线路\d+ HLS$' { 'HLS' }
                '^(线路\d+ )?FLV( 直连)?$' { 'FLV' }
                default { throw "无法识别线路名称：$line" }
            }
            if (!$menuOpen) { Invoke-PlaybackControl 'live-playback-settings' $Baseline }
            Invoke-PlaybackControl $line $Baseline -ByName
        }
        $menuOpen = $false
        $deadline = [DateTime]::UtcNow.AddSeconds(25)
        do {
            Assert-PlaybackIsolation $Baseline "等待 $line 起播"
            $log = Get-Content -Raw -LiteralPath $path
            $after = [regex]::Matches($log, $bilibiliClockPattern)
            if ($after.Count -gt $before.Count) { break }
            Start-Sleep -Milliseconds 200
        } while ([DateTime]::UtcNow -lt $deadline)
        $routes = [regex]::Matches($log, '(?:B 站|直播) (FLV|HLS|fMP4 HLS|TS HLS) 直连已就绪')
        if ($after.Count -ne $before.Count + 1 -or $after[-1].Groups['start'].Value -eq $before[-1].Groups['start'].Value -or
            $routes.Count -ne $after.Count -or $routes[-1].Groups[1].Value -ne $expected -or $log.Contains('直连切换') -or
            $log.Contains('直播中继已就绪')) {
            $stages = [regex]::Matches($log, 'live-start: ([^，\r\n]+)') | ForEach-Object { $_.Groups[1].Value }
            throw "$line 未确认新的 $expected 直连媒体时钟。播放阶段：$($stages -join ' → ')"
        }
        Write-Output "$line 已确认 $expected 直连，加载到时钟推进 $($after[-1].Groups['elapsed'].Value) 毫秒。"
    }
}

function Measure-LivePlayback([pscustomobject] $Baseline) {
    $deadline = [DateTime]::UtcNow.AddSeconds(40 + $BilibiliObserveSeconds)
    $watch = [Diagnostics.Stopwatch]::new()
    $first = $null
    $frames = @{}
    $nextReport = 60
    $last = $null
    $advanced = 0
    $recovered = $false
    $logPath = Join-Path $dbDirectory 'nsh-logs/rlive.log'
    do {
        Assert-IsolationNow $Baseline '等待直播时钟'
        $video = Find-Control 'live-native-video' -timeout 25 -Baseline $Baseline
        try {
            $label = $script:uia.Name($video)
            $rect = $script:uia.Bounds($video)
        } finally { $script:uia.Release($video) }
        if ($ObserveRecovery -and !$recovered -and (Test-Path $logPath)) {
            $log = Get-Content $logPath -Raw
            if ($log.Contains('直播直连切换至同画质中继')) {
                if (!$frames.changed_samples -or $null -eq $last -or $last -le $first) { throw '直连未推进或无动态画面。' }
                Write-Host "直连段时钟 $first → $last 秒，画面变化 $($frames.changed_samples) 次，观测 $([int]$watch.Elapsed.TotalSeconds) 秒。"
                $advanced = $last - $first
                $recovered = $true
                $frames = @{}
                $first = $null
            }
        }
        if ($recovered -and [regex]::Matches((Get-Content $logPath -Raw), $bilibiliClockPattern).Count -lt 2) {
            Start-Sleep -Milliseconds 400
            continue
        }
        if (!$ExpectRelay -and !$recovered -and (Get-CimInstance Win32_Process -Filter "ParentProcessId=$($script:app.Id) AND Name='ffmpeg.exe'")) {
            throw '直连播放启动了外部 FFmpeg。'
        }
        if ($label -match '播放位置 ([0-9]+) 秒') {
            $seconds = [int]$Matches[1]
            $last = $seconds
            if ($null -eq $first) {
                $first = $seconds
                $watch.Start()
            }
            $bounds = [pscustomobject]@{
                X = $rect.Left; Y = $rect.Top
                Width = $rect.Right - $rect.Left; Height = $rect.Bottom - $rect.Top
            }
            Assert-IsolationNow $Baseline '采样直播画面前'
            $sample = Get-LiveVideoFrameSample -App $script:app -Bounds $bounds -State $frames
            Assert-IsolationNow $Baseline '采样直播画面后'
            if ($watch.Elapsed.TotalSeconds -ge $nextReport) {
                Write-Host "已观测 $nextReport 秒，当前媒体时钟 $seconds 秒，本段画面变化 $($frames.changed_samples) 次。"
                $nextReport += 60
            }
            if ($advanced + $seconds -ge $first + $BilibiliObserveSeconds -and $watch.Elapsed.TotalSeconds -ge $BilibiliObserveSeconds -and (!$recovered -or $seconds -ge $first + 5)) {
                if (!$sample.changed_samples) { throw '未采集到可比较的画面变化，不能确认动态画面。' }
                return [pscustomobject]@{
                    Start = $first; End = $seconds
                    ObservedSeconds = [Math]::Floor($watch.Elapsed.TotalSeconds)
                    ChangedFrames = $sample.changed_samples
                    Recovered = $recovered
                }
            }
        }
        Start-Sleep -Milliseconds 400
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "未能观测直播时钟推进至少 $BilibiliObserveSeconds 秒。"
}

function Test-BilibiliFallback([pscustomobject] $Baseline) {
    $path = Join-Path $dbDirectory 'nsh-logs/rlive.log'
    $starts = [Collections.Generic.HashSet[string]]::new()
    foreach ($phase in 'FLV 直连', 'HLS 直连', 'HLS 中继') {
        $deadline = [DateTime]::UtcNow.AddSeconds(35)
        do {
            Assert-IsolationNow $Baseline "等待 B 站$phase 媒体时钟"
            if ($script:app.HasExited) { throw '切换线路期间宿主已退出。' }
            $log = Get-Content -LiteralPath $path -Raw -ErrorAction SilentlyContinue
            $advances = [regex]::Matches([string]$log, $bilibiliClockPattern)
            if ($advances.Count -gt 0 -and !$starts.Contains($advances[-1].Groups['start'].Value)) { break }
            Start-Sleep -Milliseconds 100
        } while ([DateTime]::UtcNow -lt $deadline)
        if (!$advances.Count -or !$starts.Add($advances[-1].Groups['start'].Value)) {
            $stages = [regex]::Matches([string]$log, 'live-start: ([^，\r\n]+)') | ForEach-Object { $_.Groups[1].Value }
            throw "B 站$phase 未确认新的媒体时钟推进。播放阶段：$($stages -join ' → ')"
        }
        Invoke-PlaybackControl 'live-playback-settings' $Baseline
        if (Get-CimInstance Win32_Process -Filter "ParentProcessId=$($script:app.Id) AND Name='ffmpeg.exe'") {
            throw 'B 站播放启动了外部 FFmpeg。'
        }
        Assert-IsolationNow $Baseline "检查 B 站$phase 进程"
        $script:app.Refresh()
        $ports = @(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -eq $script:app.Id)
        Assert-IsolationNow $Baseline "检查 B 站$phase 播放路径"
        $relay = $phase -eq 'HLS 中继'
        if ($script:app.Modules.ModuleName -notcontains 'libmpv-2.dll' -or [bool]$ports.Count -ne $relay -or
            $log.Contains('直播中继已就绪') -ne $relay -or $advances.Count -ne $starts.Count) {
            throw "未确认 libmpv $phase，加载次数 $($advances.Count)，中继监听 $($ports.Count)。请检查代理与可用线路。"
        }
        if ($phase -eq 'FLV 直连' -and (!$log.Contains('B 站 FLV 直连已就绪') -or $log.Contains('FLV 直连切换'))) {
            throw '初始播放不是 FLV 直连。'
        }
        if ($phase -eq 'HLS 直连' -and (!$log.Contains('B 站 FLV 直连切换至同画质 HLS') -or
            $log -notmatch 'B 站 (TS|fMP4) HLS 直连已就绪' -or $log.Contains('HLS 直连切换'))) {
            throw '切换后未确认同画质 HLS 直连。'
        }
        if ($relay -and !$log.Contains('B 站 HLS 直连切换至同画质中继')) { throw '未确认 HLS 直连回退。' }
        $elapsed = $advances[-1].Groups['elapsed'].Value
        Write-Output "$phase 已确认独立的媒体时钟推进，加载到推进 $elapsed 毫秒，宿主监听端口数 $($ports.Count)。"
        if (!$relay) {
            Invoke-PlaybackControl 'live-playback-settings' $Baseline
            $fallback = if ($phase -eq 'FLV 直连') { 'B 站 FLV 直连切换至同画质 HLS' } else { 'B 站 HLS 直连切换至同画质中继' }
            $failures = [regex]::Matches($log, '直播起播请求失败').Count
            $testConnection.Disconnect()
            $deadline = [DateTime]::UtcNow.AddSeconds(60)
            do {
                Assert-IsolationNow $Baseline "等待 $phase 自动重新取流失败"
                Start-Sleep -Milliseconds 100
                $log = Get-Content -LiteralPath $path -Raw
                if ($log.Contains($fallback) -and [regex]::Matches($log, '直播起播请求失败').Count -ge $failures + 2) { break }
                if ([DateTime]::UtcNow -ge $deadline) { throw "未观察到 $phase 断网后重新取流和首次自动补试均失败。" }
            } while ($true)
            $testConnection.Reconnect()
            Write-Output "$phase 已确认重新取流和首次补试均失败，恢复测试连接并等待第二次自动补试。"
        }
    }
    $stalls = [regex]::Matches($log, 'HLS 播放中媒体时钟停滞超时').Count
    $observation = Measure-LivePlayback $Baseline
    $log = Get-Content -LiteralPath $path -Raw
    if ([regex]::Matches($log, $bilibiliClockPattern).Count -ne $starts.Count -or
        [regex]::Matches($log, '原生播放器开始加载媒体').Count -ne $starts.Count -or
        [regex]::Matches($log, 'HLS 播放中媒体时钟停滞超时').Count -ne $stalls) {
        throw '观测期间发生了 HLS 停钟超时或额外加载。'
    }
    $backend = Get-PlaybackBackend
    $listeners = @(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -eq $script:app.Id)
    Assert-IsolationNow $Baseline '检查回退中继播放路径'
    if ($listeners.Count -ne 1) { throw '未确认回退后只有一个中继监听端口。' }
    Write-Output "$backend HLS 中继观测 $($observation.ObservedSeconds) 秒，时钟 $($observation.Start) → $($observation.End) 秒，画面变化 $($observation.ChangedFrames) 次，无额外加载，未采样到外部 FFmpeg。"
    Invoke-PlaybackControl 'live-playback-settings' $Baseline
    Invoke-PlaybackControl 'live-pause-toggle' $Baseline
    Invoke-PlaybackControl 'live-back' $Baseline
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        Assert-IsolationNow $Baseline '离开直播间后等待中继释放'
        $listeners = @(Get-NetTCPConnection -State Listen | Where-Object OwningProcess -eq $script:app.Id)
        if (!$listeners.Count) { break }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($listeners.Count -or $script:app.HasExited) { throw '未确认宿主存活且离房后释放中继。' }
    Assert-PlaybackIsolation $Baseline '离开直播间'
    Write-Output 'FLV 直连、同画质 HLS 直连与 HLS 中继均已验证，离房后中继监听已释放。'
}

function Initialize-TestDatabase([pscustomobject] $Baseline) {
    if (Test-Path -LiteralPath $env:RLIVE_DB_PATH) { return }
    Invoke-PlaybackControl 'nav-history' $Baseline
    Invoke-PlaybackControl 'create-local-database' $Baseline
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    while (!(Test-Path -LiteralPath $env:RLIVE_DB_PATH -PathType Leaf)) {
        Assert-IsolationNow $Baseline '等待临时测试库创建完成'
        if ([DateTime]::UtcNow -ge $deadline) { throw '未能创建临时测试库。' }
        Start-Sleep -Milliseconds 100
    }
    Invoke-PlaybackControl 'nav-settings' $Baseline
}

function Test-LivePlayback([pscustomobject] $Baseline) {
    . (Join-Path $PSScriptRoot 'VideoFrameObservation.ps1')
    if ($BilibiliProxyOff) {
        Initialize-TestDatabase $Baseline
        foreach ($id in 'settings-open-network', 'proxy-mode-off', 'proxy-save') {
            Invoke-PlaybackControl $id $Baseline
        }
        $saved = Find-Control 'proxy-save-success' -Baseline $Baseline
        $script:uia.Release($saved)
        Write-Output '已在临时测试库关闭应用代理。'
    }
    if ($LiveLowQuality) {
        Initialize-TestDatabase $Baseline
        if ($BilibiliProxyOff) { Invoke-PlaybackControl 'settings-network-back' $Baseline }
        $search = Find-Control 'settings-search' -Baseline $Baseline
        try { $script:uia.SetValue($search, '') } finally { $script:uia.Release($search) }
        Invoke-PlaybackControl 'settings-open-playback' $Baseline
        Invoke-PlaybackControl 'settings-quality-low' $Baseline
    }
    Invoke-PlaybackControl 'nav-live' $Baseline
    if ($LiveRoomUrl) {
        $site = ([uri]$LiveRoomUrl).Host.Split('.')[1]
        Invoke-PlaybackControl "live-site-$site" $Baseline
    }
    Invoke-PlaybackControl 'live-search-open' $Baseline
    $address = Find-Control 'live-search-input' -Baseline $Baseline
    try {
        Assert-IsolationNow $Baseline '准备填写直播间地址'
        $room = if (!$LiveRoomUrl) { $BilibiliRoomId } elseif ($site -eq 'youtube') {
            $LiveRoomUrl
        } else { ([uri]$LiveRoomUrl).Segments[-1] }
        $script:uia.SetValue($address, $room)
    } finally { $script:uia.Release($address) }
    Assert-IsolationNow $Baseline '填写直播间地址'
    Assert-PlaybackIsolation $Baseline '填写直播间地址'
    Invoke-PlaybackControl 'live-direct-submit' $Baseline
    if ($CheckBilibiliFallback) {
        Test-BilibiliFallback $Baseline
        return
    }
    if ($BilibiliSwitchLine) { Invoke-PlaybackControl 'live-playback-settings' $Baseline }
    $observation = Measure-LivePlayback $Baseline
    Assert-PlaybackIsolation $Baseline '检查直播播放'
    $script:app.Refresh()
    $loaded = $script:app.Modules.ModuleName -contains 'libmpv-2.dll'
    $log = Get-Content -LiteralPath (Join-Path $dbDirectory 'nsh-logs/rlive.log') -Raw
    $advances = [regex]::Matches($log, $bilibiliClockPattern)
    $direct = [regex]::Matches($log, '(?:B 站|直播) (FLV|HLS|fMP4 HLS|TS HLS) 直连已就绪')
    $relay = $log.Contains('直播中继已就绪')
    $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object OwningProcess -eq $script:app.Id)
    Assert-IsolationNow $Baseline '检查直播播放路径'
    Write-Output "宿主路径：$($script:app.Path)"
    if ($observation.Recovered) {
        if (!$loaded -or !$relay -or $listeners.Count -ne 1 -or $advances.Count -ne 2 -or $direct.Count -ne 1 -or
            $advances[0].Groups['start'].Value -eq $advances[1].Groups['start'].Value) { throw '未确认直连后唯一的中继加载与起播。' }
        Write-Output "自动回退，总观测 $($observation.ObservedSeconds) 秒，中继时钟 $($observation.Start) → $($observation.End) 秒，中继画面变化 $($observation.ChangedFrames) 次。"
        return
    }
    if ($advances.Count -ne 1) { throw "预期本次加载仅一次确认起播，实际 $($advances.Count) 次。" }
    if ($ExpectRelay) {
        if ($direct.Count -or !$loaded -or !$relay -or !$listeners.Count) { throw '未确认 libmpv 中继基线。' }
        Write-Output "libmpv 中继，观测 $($observation.ObservedSeconds) 秒，时钟 $($observation.Start) → $($observation.End) 秒，画面变化 $($observation.ChangedFrames) 次。"
        return
    }
    $expected = if ($BilibiliHlsFormat) { "$BilibiliHlsFormat HLS" } elseif ($LiveRoomUrl -match 'douyin|twitch|youtube') { 'HLS' } else { 'FLV' }
    if ($direct.Count -ne 1 -or $direct[0].Groups[1].Value -ne $expected -or !$loaded -or
        $relay -or $listeners.Count -or $log.Contains('直连切换')) {
        $stages = [regex]::Matches($log, 'live-start: ([^，\r\n]+)') | ForEach-Object { $_.Groups[1].Value }
        throw "未持续使用 libmpv $expected 直连。播放阶段：$($stages -join ' → ')，监听端口 $($listeners.Count)。"
    }
    $route = "libmpv $expected 直连"
    $elapsed = $advances[0].Groups['elapsed'].Value
    Write-Output "$route，加载到时钟推进 $elapsed 毫秒，观测 $($observation.ObservedSeconds) 秒，时钟 $($observation.Start) → $($observation.End) 秒，画面变化 $($observation.ChangedFrames) 次，宿主监听端口数 $($listeners.Count)，未采样到外部 FFmpeg。"
    if ($BilibiliSwitchLine) { Test-LiveSwitchLines $Baseline $expected }
}

function Test-PlaybackClock([uri] $Url, [pscustomobject] $Baseline) {
    $network = Find-Control 'settings-open-network' -Baseline $Baseline
    try {
        Assert-IsolationNow $Baseline '准备打开网络设置'
        $script:uia.Invoke($network)
    } finally { $script:uia.Release($network) }
    Assert-IsolationNow $Baseline '打开网络设置'
    $address = Find-Control 'direct-play-url' -Baseline $Baseline
    try {
        Assert-IsolationNow $Baseline '准备填写本机媒体直链'
        $script:uia.SetValue($address, $Url.AbsoluteUri)
    } finally { $script:uia.Release($address) }
    Assert-IsolationNow $Baseline '填写本机媒体直链'
    $null = Test-InputIsolation $Baseline '填写本机媒体直链'
    $submit = Find-Control 'direct-play-submit' -Baseline $Baseline
    try {
        Assert-IsolationNow $Baseline '准备启动播放'
        $script:uia.Invoke($submit)
    } finally { $script:uia.Release($submit) }
    Assert-IsolationNow $Baseline '启动播放'
    $null = Test-InputIsolation $Baseline '启动播放'

    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    $first = $null
    do {
        Assert-IsolationNow $Baseline '等待本机媒体时钟'
        $video = Find-Control 'direct-native-video' -timeout 5 -Baseline $Baseline
        try { $label = $script:uia.Name($video) } finally { $script:uia.Release($video) }
        if ($label -match '播放位置 ([0-9]+) 秒') {
            $seconds = [int]$Matches[1]
            $first ??= $seconds
            if ($seconds -ge $first + 2) { break }
        }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    $null = Test-InputIsolation $Baseline '读取播放时钟'
    if ($null -eq $first -or $seconds -lt $first + 2) { throw '媒体时钟未推进至少 2 秒。' }
    $backend = Get-PlaybackBackend
    Write-Output "播放器检查通过：$backend，媒体时钟从 $first 秒推进至 $seconds 秒。"
}

function Get-PlaybackBackend {
    $script:app.Refresh()
    $loaded = $script:app.Modules.ModuleName -contains 'libmpv-2.dll'
    if (!$loaded) { throw '未加载 libmpv。' }
    return 'libmpv'
}

function Initialize-RecordingSample([hashtable] $Preferences) {
    $id = 'bilibili_100/probe_20270101-103000'
    $folder = New-Item -ItemType Directory -Force -Path (Join-Path $dbDirectory "nsh-recording/recordings/$id")
    if ($RecordingFormat -eq 'mp4') {
        $file = Copy-Item -LiteralPath $samplePath -Destination $folder -PassThru
    } else {
        $recordingPath = Join-Path $folder.FullName "sample.$RecordingFormat"
        & ffmpeg -nostdin -hide_banner -loglevel error -i $samplePath -c copy $recordingPath
        if ($LASTEXITCODE -ne 0) { throw '生成回放样片失败。' }
        $file = Get-Item -LiteralPath $recordingPath
    }
    $protocol = @{ mp4 = 'native'; flv = 'flv'; ts = 'mpeg_ts' }[$RecordingFormat]
    $started = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 60000
    @{
        schema_version = 2; id = $id; source_kind = 'live'; source_key = 'live:bilibili:100'
        site_id = 'bilibili'; room_id = '100'; title = '本机定位检查'; user_name = 'probe'
        cover = ''; user_avatar = ''; protocol = $protocol; status = 'completed'
        started_at = $started; ended_at = $started + 16000; duration_ms = 16000; size_bytes = $file.Length
        include_danmaku = $false; continue_on_leave = $true; danmaku_count = 0; media_file = $file.Name
    } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $folder 'metadata.json')
    $Preferences['rlive-recording-positions'] = ConvertTo-Json -InputObject (,@($id, 7)) -Compress
}

function Get-RecordingPosition([pscustomobject] $Baseline) {
    $position = Find-Control 'recording-playback-position' -timeout 5 -Baseline $Baseline
    try { $label = $script:uia.Name($position) } finally { $script:uia.Release($position) }
    Assert-IsolationNow $Baseline '读取录制时钟'
    if ($label -notmatch '^([0-9]+):([0-9]{2})$') { throw '无法读取回放时间。' }
    return [int]$Matches[1] * 60 + [int]$Matches[2]
}

function Wait-RecordingAdvance([pscustomobject] $Baseline, [int] $From) {
    $deadline = [DateTime]::UtcNow.AddSeconds(5)
    $reached = $false
    do {
        $current = Get-RecordingPosition $Baseline
        if (!$reached -and $current -gt 0 -and $current -ne $From) {
            throw "预期从 $From 秒开始回放，实际首次非零读数为 $current 秒。"
        }
        if ($current -eq $From) { $reached = $true }
        if ($reached -and $current -gt $From -and [DateTime]::UtcNow -lt $deadline) { return $current }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "回放未从 $From 秒推进，最后位置为 $current 秒。"
}

function Test-RecordingSeek([pscustomobject] $Baseline) {
    Invoke-PlaybackControl 'recording-playback-pause' $Baseline
    $target = 8
    $slider = Find-Control '录制回放进度' -property Name -Baseline $Baseline
    try {
        $before = $script:uia.GetRangeValue($slider)
        if ($before -lt $target + 2 -or $before -ge 16) { throw "回放进度起点异常：$before 秒。" }
        for ($expected = $before - 0.25; $expected -ge $target; $expected -= 0.25) {
            Assert-IsolationNow $Baseline '准备步进回放进度'
            $script:uia.SetRangeValue($slider, $expected)
            $deadline = [DateTime]::UtcNow.AddSeconds(2)
            do {
                Assert-IsolationNow $Baseline '等待回放进度步进'
                $next = $script:uia.GetRangeValue($slider)
                if ($next -eq $expected) { break }
                Start-Sleep -Milliseconds 50
            } while ([DateTime]::UtcNow -lt $deadline)
            if ($next -ne $expected) { throw "回放进度未步进到 $expected 秒，实际为 $next 秒。" }
        }
    } finally { $script:uia.Release($slider) }
    Assert-PlaybackIsolation $Baseline 'RangeValuePattern 调整回放进度'
    if ((Get-RecordingPosition $Baseline) -ne $target) { throw "未确认回放进度已向后跳转至 $target 秒。" }
    Invoke-PlaybackControl 'recording-playback-pause' $Baseline
    $advanced = Wait-RecordingAdvance $Baseline $target
    if ($advanced -ne $target + 1) { throw "回放时钟未从定位处逐秒推进：$target → $advanced。" }
    Write-Output "回放进度步进通过：暂停时 $before → $target 秒，恢复后推进至 $advanced 秒，输入隔离不变。"
}

function Get-RecordingPeaks([pscustomobject] $Baseline, [string] $Phase, [int] $Count = 10) {
    $probe = @'
import json, sys, time
sys.path.insert(0, sys.argv[1])
from observe_session_audio import session_peak
peaks = []
for index in range(int(sys.argv[3])):
    time.sleep(0.09)
    peaks.append(session_peak(int(sys.argv[2])))
print(json.dumps(peaks))
'@
    $output = & $RecordingAudioPython -B -c $probe $PSScriptRoot $script:app.Id $Count
    Assert-IsolationNow $Baseline "采样回放音频：$Phase"
    if ($LASTEXITCODE -ne 0) { throw '无法采样进程音频，请确认 Python 已安装 pycaw。' }
    $peaks = $output | ConvertFrom-Json -NoEnumerate
    if ($peaks.Count -ne $Count) { throw "回放$Phase 时音频读数不完整。" }
    return ,$peaks
}

function Test-RecordingAudio([pscustomobject] $Baseline) {
    Invoke-PlaybackControl 'recording-playback-pause' $Baseline
    foreach ($phase in '初始静音', '恢复声音', '再次静音') {
        if ($phase -ne '初始静音') { Invoke-PlaybackControl 'recording-volume-toggle' $Baseline }
        $before = Get-RecordingPosition $Baseline
        Invoke-PlaybackControl 'recording-playback-pause' $Baseline
        $peaks = Get-RecordingPeaks $Baseline $phase
        Invoke-PlaybackControl 'recording-playback-pause' $Baseline
        $after = Get-RecordingPosition $Baseline
        if ($after -le $before -or $after -ge 16) { throw "回放音频检查期间未确认持续播放：$before → $after 秒。" }
        if ($peaks -contains $null) { throw "回放$phase 时未持续检测到宿主的活动音频会话。" }
        $nonzero = @($peaks | Where-Object { $_ -gt 0 }).Count
        Write-Output "回放$phase：$before → $after 秒，非零峰值 $nonzero/10，最大值 $(($peaks | Measure-Object -Maximum).Maximum)。"
        if ($phase -eq '恢复声音' ? $nonzero -lt 2 : $nonzero -ne 0) { throw "回放$phase 时音频峰值不符合预期。" }
    }
}

function Test-RecordingReplay([pscustomobject] $Baseline) {
    Initialize-TestDatabase $Baseline
    foreach ($id in 'nav-follow', 'follow-category-recording', 'recording-play') {
        Invoke-PlaybackControl $id $Baseline
    }
    $first = Wait-RecordingAdvance $Baseline 7
    $null = Get-PlaybackBackend
    Invoke-PlaybackControl 'recording-playback-pause' $Baseline
    Start-Sleep -Milliseconds 350
    $paused = Get-RecordingPosition $Baseline
    $until = [DateTime]::UtcNow.AddMilliseconds(1400)
    do {
        Start-Sleep -Milliseconds 150
        if ((Get-RecordingPosition $Baseline) -ne $paused) { throw '暂停后回放位置仍在变化。' }
    } while ([DateTime]::UtcNow -lt $until)
    Invoke-PlaybackControl 'recording-playback-pause' $Baseline
    $saved = Wait-RecordingAdvance $Baseline $paused
    if ($saved -ge 11) { throw '样片剩余不足 6 秒，无法验证进度保存。' }
    Invoke-PlaybackControl 'recording-playback-back' $Baseline
    Invoke-PlaybackControl 'recording-play' $Baseline
    $second = Wait-RecordingAdvance $Baseline $saved
    Test-RecordingSeek $Baseline
    if ($RecordingAudioPython) {
        Test-RecordingAudio $Baseline
        Invoke-PlaybackControl 'recording-volume-toggle' $Baseline
        Invoke-PlaybackControl 'recording-playback-pause' $Baseline
        $beforeExit = Get-RecordingPeaks $Baseline '离页前' 4
        if (@($beforeExit | Where-Object { $_ -gt 0 }).Count -lt 2) { throw '离页前未确认有声播放。' }
    }
    $backend = Get-PlaybackBackend
    Invoke-PlaybackControl 'recording-playback-back' $Baseline
    if ($RecordingAudioPython) {
        $afterExit = Get-RecordingPeaks $Baseline '离页后'
        if (@($afterExit | Where-Object { $_ -gt 0 }).Count) { throw '退出回放后仍有音频输出。' }
        Write-Output '有声回放返回后，宿主非零音频峰值 0/10。'
    }
    $button = Find-Control 'recording-play' -Baseline $Baseline
    $script:uia.Release($button)
    Write-Output "$backend 本机回放通过：7 → $first 秒，暂停保持 $paused 秒，恢复至 $saved 秒，重新打开后 $saved → $second 秒。"
}

$dbDirectory = Join-Path $env:TEMP ('rlive-uia-isolation-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Force -Path $dbDirectory
$previousDatabase = $env:RLIVE_DB_PATH
$previousData = $env:RLIVE_DATA_DIR
$previousAppData = $env:APPDATA
if ($MediaUrl -or $liveProbe -or $CheckRecordingReplay) { $env:RLIVE_DATA_DIR = $dbDirectory }
$env:RLIVE_DB_PATH = Join-Path $dbDirectory 'rlive.db'
$script:app = $null
$script:uia = $null
$script:nshRun = $null
$script:nshLog = Join-Path $dbDirectory 'nsh-run.log'
$script:violations = [Collections.Generic.List[string]]::new()
$startupBaseline = $null
$launchedApp = $false
$unavailableProxy = $null
$testConnection = $null

try {
    if ($liveProbe -or $CheckRecordingReplay) {
        $env:APPDATA = $dbDirectory
        $appId = (Get-Content -LiteralPath (Join-Path $repo 'nsh.json') -Raw | ConvertFrom-Json).id
        $storage = New-Item -ItemType Directory -Force -Path (Join-Path $dbDirectory $appId)
        $preferences = @{ 'rlive-player-volume' = '{"volume":5,"muted":true}' }
        if ($CheckRecordingReplay) {
            Initialize-RecordingSample $preferences
            $previousProxy = $env:HTTP_PROXY
            $previousBypass = $env:NO_PROXY
            $unavailableProxy = [Net.Sockets.Socket]::new('InterNetwork', 'Stream', 'Tcp')
            $unavailableProxy.ExclusiveAddressUse = $true
            $unavailableProxy.Bind([Net.IPEndPoint]::new([Net.IPAddress]::Loopback, 0))
            $env:HTTP_PROXY = "http://$($unavailableProxy.LocalEndPoint)"
            $env:NO_PROXY = $null
        }
        if ($BilibiliHlsFormat) {
            $preference = @{
                roomKey = ConvertTo-Json -InputObject @('bilibili', $BilibiliRoomId) -Compress
                sourceId = $null
                index = if ($BilibiliHlsFormat -eq 'TS') { 0 } else { [uint32]::MaxValue }
                updatedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
            }
            $preferences['rlive-playback-line-preferences'] = ConvertTo-Json -InputObject @($preference) -Compress
        }
        $preferences | ConvertTo-Json | Set-Content (Join-Path $storage 'storage.json')
    }
    $script:uia = [RliveRawUia]::new()
    if ($script:uia.DefaultAutoSetFocus) {
        Write-Output 'UIA 客户端：AutoSetFocus 默认 true，已设为 false。'
    } else {
        Write-Output 'UIA 客户端：AutoSetFocus 默认为 false，已确认关闭。'
    }
    if ($useDebugBackground) {
        $startupBaseline = Get-ForegroundSnapshot
        $nsh = Find-Nsh
        if ($BilibiliRecoveryProxyPort) {
            $previousProxy = $env:HTTP_PROXY
            $previousHttpsProxy = $env:HTTPS_PROXY
            $previousBypass = $env:NO_PROXY
            $testConnection = [RliveTestConnection]::new($BilibiliRecoveryProxyPort)
            $env:HTTP_PROXY = $env:HTTPS_PROXY = "http://127.0.0.1:$($testConnection.Port)"
            $env:NO_PROXY = $null
        }
        $hostName = 'nsh-app-rlive-native-windows-host'
        $existingHostIds = @(
            Get-Process -Name $hostName -ErrorAction SilentlyContinue |
                ForEach-Object { $_.Id }
        )
        $script:nshRun = Start-Process -FilePath $nsh `
            -ArgumentList @('run', '--target', 'windows', '--background', '--port', '0') `
            -WorkingDirectory $repo `
            -RedirectStandardOutput $script:nshLog `
            -RedirectStandardError (Join-Path $dbDirectory 'nsh-run.err.log') `
            -PassThru `
            -WindowStyle Hidden
        $launchedApp = $true
        $script:app = Wait-BackgroundHost $hostName $existingHostIds
        if ($MonitorHostFocus) {
            [RliveUiaIsolationNative]::PreventActivation($script:app.MainWindowHandle)
        }
        Write-Output "Debug 后台宿主：nsh run --target windows --background（PID $($script:app.Id)）。"
    } elseif ($Attach -or $ProcessId -gt 0) {
        $script:app = Find-RunningApp
        if ($Attach -and $ProcessId -le 0) {
            Write-Output "已附着到 rLiveN（PID $($script:app.Id)）。"
        }
    } else {
        $startupBaseline = Get-ForegroundSnapshot
        $script:app = Start-Process $Exe -WorkingDirectory (Split-Path $Exe) -PassThru
        $launchedApp = $true
    }
    Wait-AppWindow $script:app
    if ($useDebugBackground -and $startupBaseline) {
        $duringStartup = Get-ForegroundSnapshot
        if ($duringStartup.Handle -eq $script:app.MainWindowHandle -and
            $startupBaseline.Handle -ne $script:app.MainWindowHandle) {
            throw '后台 Debug 宿主启动阶段抢占了前台。'
        }
    }
    Start-Sleep -Milliseconds 500
    if ($startupBaseline) {
        $afterStartup = Get-ForegroundSnapshot
        if ($afterStartup.Handle -eq $script:app.MainWindowHandle -and
            $startupBaseline.Handle -ne $script:app.MainWindowHandle) {
            if ($useDebugBackground) {
                throw '后台 Debug 宿主启动阶段抢占了前台。'
            }
            Write-Output '启动阶段：应用成为前台（普通启动行为，不计入 UIA 隔离结果）。'
        } else {
            Write-Output '启动阶段：未观察到应用抢占前台。'
        }
    }
    $baseline = if ($useDebugBackground) {
        Wait-ExternalForeground $script:app -RejectHostForeground
    } else {
        Wait-ExternalForeground $script:app
    }
    Write-Output "UIA 基线：窗口 $($baseline.Handle)，PID $($baseline.ProcessId)，鼠标 ($($baseline.X),$($baseline.Y))。"

    if ($MonitorHostFocus) { Assert-IsolationNow $baseline '进入后台观测' }
    $control = Find-Control 'nav-settings'
    $null = Test-InputIsolation $baseline '只读 UIA 查找设置入口'

    $script:uia.Invoke($control)
    $script:uia.Release($control)
    $null = Find-Control 'settings-open-network'
    $null = Test-InputIsolation $baseline 'InvokePattern 打开设置页'

    $search = Find-Control 'settings-search'
    $script:uia.SetValue($search, '网络')
    $actual = $script:uia.GetValue($search)
    $script:uia.Release($search)
    if ($actual -ne '网络') {
        throw "ValuePattern 未写入设置搜索：当前值「$actual」。"
    }
    $null = Find-Control 'settings-open-network'
    $null = Test-InputIsolation $baseline 'ValuePattern 写入设置搜索'
    if ($MediaUrl -and !$script:violations.Count) { Test-PlaybackClock $MediaUrl $baseline }
    if ($CheckRecordingReplay -and !$script:violations.Count) { Test-RecordingReplay $baseline }
    if ($liveProbe -and !$script:violations.Count) {
        try { Test-LivePlayback $baseline } catch {
            $logPath = Join-Path $dbDirectory 'nsh-logs/rlive.log'
            if (Test-Path $logPath) {
                $stages = [regex]::Matches((Get-Content $logPath -Raw), 'live-start: ([^，\r\n]+)') | ForEach-Object { $_.Groups[1].Value }
                Write-Output "播放阶段：$($stages -join ' → ')"
            }
            throw
        }
    }

    if ($script:violations.Count -gt 0) {
        throw "检测到 UIA 操作影响输入隔离：`n- $($script:violations -join "`n- ")"
    }
    $scope = if ($CheckCursor) { '前台窗口、键盘焦点和鼠标位置' } else { '前台窗口和键盘焦点' }
    if ($MonitorHostFocus) {
        Write-Output '后台观测未采样到宿主取得前台或键盘焦点；不代表桌面焦点全程不变。'
    } else {
        Write-Output "UIA 隔离通过：只读查找、InvokePattern 与 ValuePattern 均未改变$scope。"
    }
} finally {
    if ($launchedApp -and $script:app -and !$script:app.HasExited) {
        $null = $script:app.CloseMainWindow()
        if (!$script:app.WaitForExit(5000)) {
            $script:app.Kill()
            $script:app.WaitForExit()
        }
    }
    if ($script:nshRun -and !$script:nshRun.HasExited) {
        if (!$script:nshRun.WaitForExit(5000)) {
            Stop-Process -Id $script:nshRun.Id -Force -ErrorAction SilentlyContinue
        }
    }
    $env:RLIVE_DB_PATH = $previousDatabase
    $env:RLIVE_DATA_DIR = $previousData
    $env:APPDATA = $previousAppData
    if ($testConnection) {
        $env:HTTP_PROXY = $previousProxy
        $env:HTTPS_PROXY = $previousHttpsProxy
        $env:NO_PROXY = $previousBypass
        $testConnection.Dispose()
    }
    if ($unavailableProxy) {
        $env:HTTP_PROXY = $previousProxy
        $env:NO_PROXY = $previousBypass
        $unavailableProxy.Dispose()
    }
    if ($script:uia) {
        $script:uia.Dispose()
    }
    Remove-Item -LiteralPath $dbDirectory -Recurse -Force -ErrorAction SilentlyContinue
}
