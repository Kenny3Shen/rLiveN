#Requires -Version 7.0

function Start-LiveDisplayObservation {
    [CmdletBinding()]
    param(
        [ValidateRange(0, 30000)]
        [int] $InitialTimeoutMilliseconds = 2000
    )

    if (!('LiveDisplayObservation' -as [type])) {
        if (!$IsWindows) { throw '显示器状态观察仅支持 Windows' }
        Add-Type -TypeDefinition @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;

public sealed class LiveDisplayTransition
{
    internal LiveDisplayTransition(DateTime utc, string state)
    {
        Utc = utc;
        State = state;
    }

    public DateTime Utc { get; }

    public string State { get; }
}

public sealed class LiveDisplayObservation : IDisposable
{
    private const uint DEVICE_NOTIFY_CALLBACK = 0x00000002;
    private const int DataOffset = 20;
    private const string UnknownState = "unknown";

    private static readonly Guid ConsoleDisplayStateGuid =
        new Guid("6fe69556-704a-47a0-8f24-c28d936fda47");
    private static readonly ConcurrentDictionary<long, LiveDisplayObservation> Instances =
        new ConcurrentDictionary<long, LiveDisplayObservation>();
    private static readonly DeviceNotifyCallback Callback = OnPowerSettingChanged;
    private static readonly IntPtr CallbackPointer =
        Marshal.GetFunctionPointerForDelegate(Callback);
    private static long nextId;

    private readonly object sync = new object();
    private readonly List<LiveDisplayTransition> transitions =
        new List<LiveDisplayTransition>();
    private readonly ManualResetEventSlim initialized = new ManualResetEventSlim(false);
    private readonly long id;
    private string state = UnknownState;
    private string lastRecordedState;
    private bool hasState;
    private bool disposed;
    private IntPtr subscribeParameters;
    private IntPtr registrationHandle;

    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    private delegate uint DeviceNotifyCallback(IntPtr context, uint type, IntPtr setting);

    [StructLayout(LayoutKind.Sequential)]
    private struct DeviceNotifySubscribeParameters
    {
        public IntPtr Callback;
        public IntPtr Context;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PowerBroadcastSettingHeader
    {
        public Guid PowerSetting;
        public uint DataLength;
    }

    [DllImport("powrprof.dll", ExactSpelling = true)]
    private static extern uint PowerSettingRegisterNotification(
        ref Guid settingGuid,
        uint flags,
        IntPtr recipient,
        out IntPtr registrationHandle);

    [DllImport("powrprof.dll", ExactSpelling = true)]
    private static extern uint PowerSettingUnregisterNotification(IntPtr registrationHandle);

    public LiveDisplayObservation(int initialTimeoutMilliseconds = 2000)
    {
        id = Interlocked.Increment(ref nextId);
        Instances[id] = this;

        var parameters = new DeviceNotifySubscribeParameters
        {
            Callback = CallbackPointer,
            Context = new IntPtr(id)
        };
        subscribeParameters = Marshal.AllocHGlobal(
            Marshal.SizeOf<DeviceNotifySubscribeParameters>());
        Marshal.StructureToPtr(parameters, subscribeParameters, false);

        Guid settingGuid = ConsoleDisplayStateGuid;
        uint error = PowerSettingRegisterNotification(
            ref settingGuid,
            DEVICE_NOTIFY_CALLBACK,
            subscribeParameters,
            out registrationHandle);
        if (error != 0)
        {
            CleanupRegistration();
            throw new Win32Exception(
                unchecked((int)error),
                "PowerSettingRegisterNotification failed");
        }

        if (initialTimeoutMilliseconds > 0)
        {
            initialized.Wait(initialTimeoutMilliseconds);
        }
    }

    public string State
    {
        get
        {
            lock (sync)
            {
                return state;
            }
        }
    }

    public LiveDisplayTransition[] DrainTransitions()
    {
        lock (sync)
        {
            if (transitions.Count == 0)
            {
                return Array.Empty<LiveDisplayTransition>();
            }

            LiveDisplayTransition[] drained = transitions.ToArray();
            transitions.Clear();
            return drained;
        }
    }

    public void Dispose()
    {
        IntPtr handle;
        IntPtr recipient;

        lock (sync)
        {
            if (disposed)
            {
                return;
            }

            disposed = true;
            handle = registrationHandle;
            recipient = subscribeParameters;
            registrationHandle = IntPtr.Zero;
            subscribeParameters = IntPtr.Zero;
        }

        Instances.TryRemove(id, out _);
        if (handle != IntPtr.Zero)
        {
            PowerSettingUnregisterNotification(handle);
        }
        if (recipient != IntPtr.Zero)
        {
            Marshal.FreeHGlobal(recipient);
        }

        initialized.Set();
        initialized.Dispose();
    }

    private void CleanupRegistration()
    {
        Instances.TryRemove(id, out _);
        if (registrationHandle != IntPtr.Zero)
        {
            PowerSettingUnregisterNotification(registrationHandle);
            registrationHandle = IntPtr.Zero;
        }
        if (subscribeParameters != IntPtr.Zero)
        {
            Marshal.FreeHGlobal(subscribeParameters);
            subscribeParameters = IntPtr.Zero;
        }
    }

    private static uint OnPowerSettingChanged(IntPtr context, uint type, IntPtr setting)
    {
        try
        {
            LiveDisplayObservation observation;
            if (
                setting == IntPtr.Zero ||
                !Instances.TryGetValue(context.ToInt64(), out observation)
            )
            {
                return 0;
            }

            observation.HandlePowerSetting(setting);
            return 0;
        }
        catch
        {
            return 87;
        }
    }

    private void HandlePowerSetting(IntPtr setting)
    {
        var header = Marshal.PtrToStructure<PowerBroadcastSettingHeader>(setting);
        if (
            header.PowerSetting != ConsoleDisplayStateGuid ||
            header.DataLength != sizeof(uint)
        )
        {
            return;
        }

        int value = Marshal.ReadInt32(setting, DataOffset);
        string nextState = value switch
        {
            0 => "off",
            1 => "on",
            2 => "dim",
            _ => UnknownState
        };
        DateTime observedUtc = DateTime.UtcNow;

        lock (sync)
        {
            if (disposed)
            {
                return;
            }

            bool firstCallback = !hasState;
            state = nextState;
            hasState = true;
            if (
                !firstCallback &&
                !string.Equals(nextState, lastRecordedState, StringComparison.Ordinal)
            )
            {
                transitions.Add(new LiveDisplayTransition(observedUtc, nextState));
            }
            lastRecordedState = nextState;
            initialized.Set();
        }
    }
}
'@
    }

    return [LiveDisplayObservation]::new($InitialTimeoutMilliseconds)
}
