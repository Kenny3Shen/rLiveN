#Requires -Version 7.0
[CmdletBinding()]
param(
    [string] $Exe,
    [switch] $CheckCursor,
    [switch] $DebugBackground,
    [switch] $Attach,
    [int] $ProcessId,
    [int] $WaitSeconds = 180
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$useDebugBackground = $DebugBackground -or (!$Exe -and !$Attach -and $ProcessId -le 0)
if ($useDebugBackground -and ($Attach -or $ProcessId -gt 0)) {
    throw '-DebugBackground 不能与 -Attach 或 -ProcessId 同时使用。'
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
    [DllImport("user32.dll")]
    public static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    public static extern bool GetCursorPos(out RliveUiaPoint point);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetWindowText(IntPtr window, StringBuilder text, int count);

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
    private const int PropertyAutomationId = 30011;
    private const int PatternInvoke = 10000;
    private const int PatternValue = 10002;
    private const int SlotRelease = 2;
    private const int SlotInvoke = 3;
    private const int SlotSetValue = 3;
    private const int SlotGetCurrentValue = 4;
    private const int SlotFindFirst = 5;
    private const int SlotElementFromHandle = 6;
    private const int SlotGetCurrentPattern = 16;
    private const int SlotCreatePropertyCondition = 23;
    private const int SlotCurrentIsEnabled = 28;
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
    private delegate int GetBstrDelegate(IntPtr self, out IntPtr value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int SetAutoSetFocusDelegate(IntPtr self, int value);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int InvokeDelegate(IntPtr self);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int SetValueDelegate(IntPtr self, IntPtr value);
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
        int variantSize = IntPtr.Size == 8 ? 24 : 16;
        IntPtr variant = Marshal.AllocHGlobal(variantSize);
        for (int offset = 0; offset < variantSize; offset++) {
            Marshal.WriteByte(variant, offset, 0);
        }
        IntPtr condition = IntPtr.Zero;
        try {
            Marshal.GetNativeVariantForObject(automationId, variant);
            Check(Function<CreatePropertyConditionDelegate>(automation_, SlotCreatePropertyCondition)(
                automation_,
                PropertyAutomationId,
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

    public bool IsEnabled(IntPtr element) {
        int enabled;
        Check(Function<GetBoolDelegate>(element, SlotCurrentIsEnabled)(element, out enabled));
        return enabled != 0;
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

function Get-ForegroundSnapshot {
    $handle = [RliveUiaIsolationNative]::GetForegroundWindow()
    $point = [RliveUiaPoint]::new()
    $null = [RliveUiaIsolationNative]::GetCursorPos([ref]$point)
    $title = [Text.StringBuilder]::new(512)
    $null = [RliveUiaIsolationNative]::GetWindowText($handle, $title, $title.Capacity)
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
        Title = $title.ToString()
        FocusHandle = $focusHandle
        X = $point.X
        Y = $point.Y
    }
}

function Test-InputIsolation([pscustomobject] $Baseline, [string] $Step) {
    Start-Sleep -Milliseconds 150
    $current = Get-ForegroundSnapshot
    if ($current.Handle -ne $Baseline.Handle) {
        $script:violations.Add("步骤「$Step」改变了前台窗口：$($Baseline.Title)($($Baseline.Handle)) → $($current.Title)($($current.Handle))。")
        Write-Output "  [抢占] $Step"
        return $false
    }
    if ($current.FocusHandle -ne $Baseline.FocusHandle) {
        $script:violations.Add("步骤「$Step」改变了键盘焦点：$($Baseline.FocusHandle) → $($current.FocusHandle)。")
        Write-Output "  [键盘焦点变化] $Step"
        return $false
    }
    if ($CheckCursor -and ($current.X -ne $Baseline.X -or $current.Y -ne $Baseline.Y)) {
        $script:violations.Add("步骤「$Step」移动了鼠标：($($Baseline.X),$($Baseline.Y)) → ($($current.X),$($current.Y))。")
        Write-Output "  [移动鼠标] $Step"
        return $false
    }
    Write-Output "  [未变化] $Step"
    return $true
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

function Wait-ExternalForeground([System.Diagnostics.Process] $Process) {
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
        if (!$notified) {
            Write-Output 'rLiveN 当前位于前台；请切换到另一个窗口，测试会在前台稳定后继续。'
            $notified = $true
        }
        Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw '等待其他窗口进入前台超时；未开始 UIA 操作。'
}

function Find-Control([string] $value, [string] $property = 'AutomationId', [int] $timeout = 20) {
    if ($property -ne 'AutomationId') {
        throw "RliveRawUia 当前只按 AutomationId 查找，收到属性：$property"
    }
    $deadline = [DateTime]::UtcNow.AddSeconds($timeout)
    do {
        $script:app.Refresh()
        if ($script:app.HasExited) {
            throw "应用退出 $($script:app.ExitCode)，等待控件 $value 失败。"
        }
        if ($script:app.MainWindowHandle -ne [IntPtr]::Zero) {
            $root = [IntPtr]::Zero
            try {
                $root = $script:uia.ElementFromHandle($script:app.MainWindowHandle)
                $found = $script:uia.FindByAutomationId($root, $value)
                if ($found -ne [IntPtr]::Zero) {
                    if ($script:uia.IsEnabled($found)) {
                        return $found
                    }
                    $script:uia.Release($found)
                }
            } catch {
            } finally {
                if ($root -ne [IntPtr]::Zero) {
                    $script:uia.Release($root)
                }
            }
        }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "找不到可用控件：$value"
}

$dbDirectory = Join-Path $env:TEMP ('rlive-uia-isolation-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Force -Path $dbDirectory
$previousDatabase = $env:RLIVE_DB_PATH
$env:RLIVE_DB_PATH = Join-Path $dbDirectory 'rlive.db'
$script:app = $null
$script:uia = $null
$script:nshRun = $null
$script:nshLog = Join-Path $dbDirectory 'nsh-run.log'
$script:violations = [Collections.Generic.List[string]]::new()
$startupBaseline = $null
$launchedApp = $false

try {
    $script:uia = [RliveRawUia]::new()
    if ($script:uia.DefaultAutoSetFocus) {
        Write-Output 'UIA 客户端：AutoSetFocus 默认 true，已设为 false。'
    } else {
        Write-Output 'UIA 客户端：AutoSetFocus 默认为 false，已确认关闭。'
    }
    if ($useDebugBackground) {
        $startupBaseline = Get-ForegroundSnapshot
        $nsh = Find-Nsh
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
    Start-Sleep -Milliseconds 500
    if ($startupBaseline) {
        $afterStartup = Get-ForegroundSnapshot
        if ($afterStartup.Handle -eq $script:app.MainWindowHandle -and
            $startupBaseline.Handle -ne $script:app.MainWindowHandle) {
            Write-Output '启动阶段：应用成为前台（普通启动行为，不计入 UIA 隔离结果）。'
        } else {
            Write-Output '启动阶段：未观察到应用抢占前台。'
        }
    }
    $baseline = Wait-ExternalForeground $script:app
    Write-Output "UIA 基线：$($baseline.Title)($($baseline.Handle))，鼠标 ($($baseline.X),$($baseline.Y))。"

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

    if ($script:violations.Count -gt 0) {
        throw "检测到 UIA 操作影响输入隔离：`n- $($script:violations -join "`n- ")"
    }
    $scope = if ($CheckCursor) { '前台窗口、键盘焦点和鼠标位置' } else { '前台窗口和键盘焦点' }
    Write-Output "UIA 隔离通过：只读查找、InvokePattern 与 ValuePattern 均未改变$scope。"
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
    if ($script:uia) {
        $script:uia.Dispose()
    }
    Remove-Item -LiteralPath $dbDirectory -Recurse -Force -ErrorAction SilentlyContinue
}
