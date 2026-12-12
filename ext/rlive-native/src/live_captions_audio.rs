//! 从本进程实际呈现的音频采样，避免另一个 HLS 客户端追到播放器前方。
//!
//! Windows process loopback 要求 build 20348+。只采集当前 PID 的进程树，绝不回退
//! 到系统混音或独立网络解码。COM ABI 对照 Windows SDK audioclient.h、
//! audioclientactivationparams.h 和微软 ApplicationLoopback 示例。
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use tokio::sync::mpsc;

pub(super) struct RenderedAudio {
    pub windows: mpsc::Receiver<Result<Vec<f32>, String>>,
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl RenderedAudio {
    pub fn start(window_samples: usize) -> Result<Self, String> {
        if window_samples == 0 {
            return Err("音频采样窗口无效".into());
        }
        let (sender, windows) = mpsc::channel(4);
        let stop = Arc::new(AtomicBool::new(false));
        let cancelled = stop.clone();
        let thread = std::thread::Builder::new()
            .name("caption-rendered-audio".into())
            .spawn(move || {
                if let Err(message) = platform::capture(window_samples, &sender, &cancelled) {
                    // 失败必须送达；满队列时消费者会先读完有限的已播放音频。
                    let _ = sender.blocking_send(Err(message));
                }
            })
            .map_err(|_| "无法启动播放器音频采样".to_owned())?;
        Ok(Self {
            windows,
            stop,
            thread: Some(thread),
        })
    }

    pub async fn shutdown(mut self) {
        self.stop.store(true, Ordering::Release);
        // Unblock a worker trying to report failure to a full queue, and discard queued audio.
        self.windows.close();
        if let Some(thread) = self.thread.take() {
            let _ = tokio::task::spawn_blocking(move || thread.join()).await;
        }
    }
}

impl Drop for RenderedAudio {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
    }
}

pub(super) fn process_loopback_supported() -> bool {
    platform::process_loopback_supported()
}

#[cfg(not(windows))]
mod platform {
    use super::*;
    pub fn process_loopback_supported() -> bool {
        false
    }
    pub fn capture(
        _: usize,
        _: &mpsc::Sender<Result<Vec<f32>, String>>,
        _: &AtomicBool,
    ) -> Result<(), String> {
        Err("当前平台不支持播放器进程音频采样".into())
    }
}

#[cfg(any(windows, test))]
fn append_pcm(samples: &mut Vec<f32>, pcm: &[i16]) {
    samples.extend(pcm.iter().map(|value| f32::from(*value) / 32768.0));
}

#[cfg(windows)]
mod platform {
    use super::*;
    use std::{ffi::c_void, mem::size_of, ptr, sync::mpsc as sync_channel, time::Duration};

    type HResult = i32;
    #[repr(C)]
    #[derive(Clone, Copy, PartialEq, Eq)]
    struct Guid {
        a: u32,
        b: u16,
        c: u16,
        d: [u8; 8],
    }
    const UNKNOWN: Guid = Guid {
        a: 0,
        b: 0,
        c: 0,
        d: [0xc0, 0, 0, 0, 0, 0, 0, 0x46],
    };
    const AGILE: Guid = Guid {
        a: 0x94ea2b94,
        b: 0xe9cc,
        c: 0x49e0,
        d: [0xc0, 0xff, 0xee, 0x64, 0xca, 0x8f, 0x5b, 0x90],
    };
    const HANDLER: Guid = Guid {
        a: 0x41d949ab,
        b: 0x9862,
        c: 0x444a,
        d: [0x80, 0xf6, 0xc2, 0x61, 0x33, 0x4d, 0xa5, 0xeb],
    };
    const AUDIO_CLIENT: Guid = Guid {
        a: 0x1cb9ad4c,
        b: 0xdbfa,
        c: 0x4c32,
        d: [0xb1, 0x78, 0xc2, 0xf5, 0x68, 0xa7, 0x03, 0xb2],
    };
    const CAPTURE_CLIENT: Guid = Guid {
        a: 0xc8adbd64,
        b: 0xe71e,
        c: 0x48a0,
        d: [0xa4, 0xde, 0x18, 0x5c, 0x39, 0x5c, 0xd3, 0x17],
    };

    #[repr(C)]
    struct Blob {
        size: u32,
        bytes: *mut u8,
    }
    #[repr(C)]
    struct PropVariant {
        kind: u16,
        reserved: [u16; 3],
        blob: Blob,
    }
    #[repr(C)]
    struct ActivationParams {
        activation_type: u32,
        pid: u32,
        mode: u32,
    }
    #[repr(C, packed(2))]
    struct WaveFormat {
        tag: u16,
        channels: u16,
        rate: u32,
        bytes_per_second: u32,
        block_align: u16,
        bits: u16,
        extra: u16,
    }

    #[repr(C)]
    struct OsVersionInfo {
        size: u32,
        major: u32,
        minor: u32,
        build: u32,
        platform: u32,
        service_pack: [u16; 128],
        service_pack_major: u16,
        service_pack_minor: u16,
        suite_mask: u16,
        product_type: u8,
        reserved: u8,
    }

    #[link(name = "ntdll")]
    unsafe extern "system" {
        fn RtlGetVersion(version: *mut OsVersionInfo) -> HResult;
    }

    pub fn process_loopback_supported() -> bool {
        let mut version = OsVersionInfo {
            size: size_of::<OsVersionInfo>() as u32,
            major: 0,
            minor: 0,
            build: 0,
            platform: 0,
            service_pack: [0; 128],
            service_pack_major: 0,
            service_pack_minor: 0,
            suite_mask: 0,
            product_type: 0,
            reserved: 0,
        };
        unsafe { RtlGetVersion(&mut version) >= 0 && version.build >= 20_348 }
    }

    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(reserved: *mut c_void, mode: u32) -> HResult;
        fn CoUninitialize();
    }
    #[link(name = "Mmdevapi")]
    unsafe extern "system" {
        fn ActivateAudioInterfaceAsync(
            path: *const u16,
            iid: *const Guid,
            params: *const PropVariant,
            handler: *mut c_void,
            operation: *mut *mut c_void,
        ) -> HResult;
    }

    // 这些指针只在初始化了 MTA 的采集线程使用；每个成功取得的 COM 引用恰好释放一次。
    struct Com(*mut c_void);
    impl Com {
        unsafe fn method<T: Copy>(&self, index: usize) -> T {
            unsafe { std::mem::transmute_copy(&(*(*(self.0 as *mut *mut *mut c_void)).add(index))) }
        }
    }
    impl Drop for Com {
        fn drop(&mut self) {
            let release: unsafe extern "system" fn(*mut c_void) -> u32 = unsafe { self.method(2) };
            unsafe {
                release(self.0);
            }
        }
    }
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe {
                CoUninitialize();
            }
        }
    }

    #[repr(C)]
    struct Completion {
        vtable: *const CompletionVtable,
        sender: sync_channel::SyncSender<Result<Activated, HResult>>,
    }
    // AudioClient 在两个已初始化的 MTA 线程之间转交。所有退出路径（含超时竞态）
    // 都由 Com::drop 释放，不在 channel 中传递没有析构行为的整数句柄。
    struct Activated(Com);
    unsafe impl Send for Activated {}

    // vtable 永久静态，sender 是线程安全的；COM 可从 MTA 调用或释放回调。
    unsafe impl Send for Completion {}
    unsafe impl Sync for Completion {}
    #[repr(C)]
    struct CompletionVtable {
        query: unsafe extern "system" fn(*mut Completion, *const Guid, *mut *mut c_void) -> HResult,
        add: unsafe extern "system" fn(*mut Completion) -> u32,
        release: unsafe extern "system" fn(*mut Completion) -> u32,
        complete: unsafe extern "system" fn(*mut Completion, *mut c_void) -> HResult,
    }
    static VTABLE: CompletionVtable = CompletionVtable {
        query,
        add,
        release,
        complete,
    };
    unsafe extern "system" fn query(
        this: *mut Completion,
        iid: *const Guid,
        output: *mut *mut c_void,
    ) -> HResult {
        if output.is_null() || iid.is_null() {
            return 0x80004003_u32 as i32;
        }
        unsafe {
            *output = ptr::null_mut();
        }
        if unsafe { [UNKNOWN, AGILE, HANDLER].contains(&*iid) } {
            unsafe {
                *output = this.cast();
                add(this);
            }
            0
        } else {
            0x80004002_u32 as i32
        }
    }
    unsafe extern "system" fn add(this: *mut Completion) -> u32 {
        unsafe {
            Arc::increment_strong_count(this);
        }
        2
    }
    unsafe extern "system" fn release(this: *mut Completion) -> u32 {
        unsafe {
            Arc::decrement_strong_count(this);
        }
        1
    }
    unsafe extern "system" fn complete(this: *mut Completion, operation: *mut c_void) -> HResult {
        let borrowed = std::mem::ManuallyDrop::new(Com(operation));
        let get: unsafe extern "system" fn(*mut c_void, *mut HResult, *mut *mut c_void) -> HResult =
            unsafe { borrowed.method(3) };
        let mut status = 0;
        let mut audio = ptr::null_mut();
        let result = unsafe { get(operation, &mut status, &mut audio) };
        let outcome = if result < 0 || status < 0 {
            if !audio.is_null() {
                drop(Com(audio));
            }
            Err(if result < 0 { result } else { status })
        } else if audio.is_null() {
            Err(0x80004003_u32 as i32)
        } else {
            // GetActivateResult owns an IUnknown reference, not an IAudioClient vtable.
            let unknown = Com(audio);
            let query: unsafe extern "system" fn(
                *mut c_void,
                *const Guid,
                *mut *mut c_void,
            ) -> HResult = unsafe { unknown.method(0) };
            let mut client = ptr::null_mut();
            let result = unsafe { query(unknown.0, &AUDIO_CLIENT, &mut client) };
            if result < 0 || client.is_null() {
                if !client.is_null() {
                    drop(Com(client));
                }
                Err(if result < 0 {
                    result
                } else {
                    0x80004003_u32 as i32
                })
            } else {
                Ok(Activated(Com(client)))
            }
        };
        // Receiver timeout and a completed-but-unread channel both release the owned COM reference.
        let _ = unsafe { &*this }.sender.send(outcome);
        0
    }

    fn check(status: HResult) -> Result<(), String> {
        if status < 0 {
            Err(format!(
                "无法采样播放器实际音频（Windows 音频错误 0x{:08X}）；需要 Windows 11 或 build 20348 及以上系统",
                status as u32
            ))
        } else {
            Ok(())
        }
    }

    fn activate(stop: &AtomicBool) -> Result<Com, String> {
        let (sender, receiver) = sync_channel::sync_channel(1);
        let handler = Arc::new(Completion {
            vtable: &VTABLE,
            sender,
        });
        let mut params = ActivationParams {
            activation_type: 1,
            pid: std::process::id(),
            mode: 0,
        };
        let variant = PropVariant {
            kind: 65,
            reserved: [0; 3],
            blob: Blob {
                size: std::mem::size_of::<ActivationParams>() as u32,
                bytes: (&mut params as *mut ActivationParams).cast(),
            },
        };
        let path: Vec<u16> = "VAD\\Process_Loopback\0".encode_utf16().collect();
        let mut operation = ptr::null_mut();
        check(unsafe {
            ActivateAudioInterfaceAsync(
                path.as_ptr(),
                &AUDIO_CLIENT,
                &variant,
                Arc::as_ptr(&handler).cast_mut().cast(),
                &mut operation,
            )
        })?;
        if operation.is_null() {
            return Err("播放器音频采样初始化失败".into());
        }
        let _operation = Com(operation);
        let result = wait_for_activation(&receiver, stop)?;
        match result {
            Ok(Activated(client)) => Ok(client),
            Err(status) => {
                check(status)?;
                unreachable!()
            }
        }
    }

    fn wait_for_activation(
        receiver: &sync_channel::Receiver<Result<Activated, HResult>>,
        stop: &AtomicBool,
    ) -> Result<Result<Activated, HResult>, String> {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            if stop.load(Ordering::Acquire) {
                return Err("播放器音频采样已取消".into());
            }
            let remaining = deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                return Err("播放器音频采样初始化超时".into());
            }
            match receiver.recv_timeout(remaining.min(Duration::from_millis(50))) {
                Ok(result) => return Ok(result),
                Err(sync_channel::RecvTimeoutError::Timeout) => {}
                Err(sync_channel::RecvTimeoutError::Disconnected) => {
                    return Err("播放器音频采样初始化失败".into());
                }
            }
        }
    }

    pub fn capture(
        window: usize,
        sender: &mpsc::Sender<Result<Vec<f32>, String>>,
        stop: &AtomicBool,
    ) -> Result<(), String> {
        check(unsafe { CoInitializeEx(ptr::null_mut(), 0) })?;
        let _apartment = Apartment;
        let client = activate(stop)?;
        let format = WaveFormat {
            tag: 1,
            channels: 1,
            rate: 16_000,
            bytes_per_second: 32_000,
            block_align: 2,
            bits: 16,
            extra: 0,
        };
        let initialize: unsafe extern "system" fn(
            *mut c_void,
            i32,
            u32,
            i64,
            i64,
            *const WaveFormat,
            *const Guid,
        ) -> HResult = unsafe { client.method(3) };
        // LOOPBACK | AUTOCONVERTPCM。轮询采样，不依赖 UI/媒体线程或设备的事件回调。
        check(unsafe { initialize(client.0, 0, 0x80020000, 200_000, 0, &format, ptr::null()) })?;
        let service: unsafe extern "system" fn(
            *mut c_void,
            *const Guid,
            *mut *mut c_void,
        ) -> HResult = unsafe { client.method(14) };
        let mut capture = ptr::null_mut();
        check(unsafe { service(client.0, &CAPTURE_CLIENT, &mut capture) })?;
        if capture.is_null() {
            return Err("播放器音频采样服务不可用".into());
        }
        let capture = Com(capture);
        let start: unsafe extern "system" fn(*mut c_void) -> HResult = unsafe { client.method(10) };
        check(unsafe { start(client.0) })?;
        let result = read_packets(&capture, window, sender, stop);
        let halt: unsafe extern "system" fn(*mut c_void) -> HResult = unsafe { client.method(11) };
        unsafe {
            halt(client.0);
        }
        result
    }

    fn read_packets(
        capture: &Com,
        window: usize,
        sender: &mpsc::Sender<Result<Vec<f32>, String>>,
        stop: &AtomicBool,
    ) -> Result<(), String> {
        let next: unsafe extern "system" fn(*mut c_void, *mut u32) -> HResult =
            unsafe { capture.method(5) };
        let get: unsafe extern "system" fn(
            *mut c_void,
            *mut *mut u8,
            *mut u32,
            *mut u32,
            *mut u64,
            *mut u64,
        ) -> HResult = unsafe { capture.method(3) };
        let release: unsafe extern "system" fn(*mut c_void, u32) -> HResult =
            unsafe { capture.method(4) };
        let mut samples = Vec::with_capacity(window + 4096);
        let mut first = true;
        while !stop.load(Ordering::Acquire) && !sender.is_closed() {
            let mut packet = 0;
            check(unsafe { next(capture.0, &mut packet) })?;
            if packet == 0 {
                std::thread::sleep(Duration::from_millis(10));
                continue;
            }
            let mut data = ptr::null_mut();
            let (mut frames, mut flags) = (0, 0);
            check(unsafe {
                get(
                    capture.0,
                    &mut data,
                    &mut frames,
                    &mut flags,
                    ptr::null_mut(),
                    ptr::null_mut(),
                )
            })?;
            // 首包的 discontinuity 是正常初始边界；后续丢样不允许拼接成错误语句。
            let discontinuity = !first && flags & 1 != 0;
            first = false;
            if flags & 2 != 0 {
                samples.resize(samples.len() + frames as usize, 0.0);
            } else if !data.is_null() {
                append_pcm(&mut samples, unsafe {
                    std::slice::from_raw_parts(data.cast::<i16>(), frames as usize)
                });
            }
            check(unsafe { release(capture.0, frames) })?;
            if discontinuity {
                return Err("播放器音频采样发生中断，请重新开启字幕".into());
            }
            while samples.len() >= window {
                let remaining = samples.split_off(window);
                let pcm = std::mem::replace(&mut samples, remaining);
                match sender.try_send(Ok(pcm)) {
                    Ok(()) => {}
                    Err(mpsc::error::TrySendError::Closed(_)) => return Ok(()),
                    Err(mpsc::error::TrySendError::Full(_)) => {
                        return Err("语音识别处理速度不足，已停止字幕以避免持续积压".into());
                    }
                }
            }
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::sync::atomic::AtomicUsize;

        #[repr(C)]
        struct FakeAudio {
            vtable: *const [usize; 3],
            releases: AtomicUsize,
        }
        unsafe extern "system" fn fake_query(
            this: *mut c_void,
            iid: *const Guid,
            output: *mut *mut c_void,
        ) -> HResult {
            assert!(unsafe { *iid == AUDIO_CLIENT });
            unsafe {
                *output = this;
            }
            0
        }
        unsafe extern "system" fn fake_add(_: *mut c_void) -> u32 {
            1
        }
        unsafe extern "system" fn fake_release(this: *mut c_void) -> u32 {
            unsafe { &*this.cast::<FakeAudio>() }
                .releases
                .fetch_add(1, Ordering::SeqCst);
            1
        }
        #[repr(C)]
        struct FakeOperation {
            vtable: *const [usize; 4],
            audio: *mut c_void,
            call_result: HResult,
            activation_result: HResult,
        }
        unsafe extern "system" fn fake_get(
            this: *mut c_void,
            status: *mut HResult,
            output: *mut *mut c_void,
        ) -> HResult {
            let operation = unsafe { &*this.cast::<FakeOperation>() };
            unsafe {
                *status = operation.activation_result;
                *output = operation.audio;
            }
            operation.call_result
        }

        fn completion_releases(
            call_result: HResult,
            activation_result: HResult,
            abandon_before_send: bool,
        ) -> usize {
            let audio_vtable = [
                fake_query as *const () as usize,
                fake_add as *const () as usize,
                fake_release as *const () as usize,
            ];
            let mut audio = FakeAudio {
                vtable: &audio_vtable,
                releases: AtomicUsize::new(0),
            };
            let operation_vtable = [0, 0, 0, fake_get as *const () as usize];
            let mut operation = FakeOperation {
                vtable: &operation_vtable,
                audio: (&mut audio as *mut FakeAudio).cast(),
                call_result,
                activation_result,
            };
            let (sender, receiver) = sync_channel::sync_channel(1);
            let handler = Arc::new(Completion {
                vtable: &VTABLE,
                sender,
            });
            if abandon_before_send {
                drop(receiver);
            } else {
                unsafe {
                    complete(
                        Arc::as_ptr(&handler).cast_mut(),
                        (&mut operation as *mut FakeOperation).cast(),
                    );
                }
                // Also cover timeout racing after a successful send but before receiving the pointer.
                drop(receiver);
                return audio.releases.load(Ordering::SeqCst);
            }
            unsafe {
                complete(
                    Arc::as_ptr(&handler).cast_mut(),
                    (&mut operation as *mut FakeOperation).cast(),
                );
            }
            audio.releases.load(Ordering::SeqCst)
        }

        #[test]
        fn activation_failure_releases_non_null_result() {
            assert_eq!(completion_releases(-1, 0, false), 1);
            assert_eq!(completion_releases(0, -1, false), 1);
        }

        #[test]
        fn activation_timeout_releases_unknown_and_audio_client() {
            assert_eq!(completion_releases(0, 0, true), 2);
            assert_eq!(completion_releases(0, 0, false), 2);
        }

        #[test]
        fn activation_wait_observes_cancel_without_waiting_for_callback() {
            let (_sender, receiver) = sync_channel::sync_channel(1);
            let stop = Arc::new(AtomicBool::new(false));
            let cancelled = stop.clone();
            let worker = std::thread::spawn(move || {
                assert!(
                    wait_for_activation(&receiver, &cancelled)
                        .err()
                        .unwrap()
                        .contains("取消")
                );
            });
            stop.store(true, Ordering::Release);
            worker.join().unwrap();
        }

        #[test]
        fn sdk_abi_layout_matches_windows_headers() {
            assert_eq!(size_of::<Guid>(), 16);
            assert_eq!(size_of::<ActivationParams>(), 12);
            assert_eq!(size_of::<WaveFormat>(), 18);
            assert_eq!(size_of::<OsVersionInfo>(), 284);
            assert_eq!(
                size_of::<PropVariant>(),
                if size_of::<usize>() == 8 { 24 } else { 16 }
            );
        }
    }
}

pub(super) fn is_silent(pcm: &[f32]) -> bool {
    !pcm.is_empty()
        && pcm
            .iter()
            .map(|sample| f64::from(*sample).powi(2))
            .sum::<f64>()
            / (pcm.len() as f64)
            < 0.0001_f64.powi(2)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pcm_conversion_preserves_silence_sign_and_full_scale() {
        let mut samples = vec![0.25];
        append_pcm(&mut samples, &[i16::MIN, -16384, 0, 16384, i16::MAX]);
        assert_eq!(samples, vec![0.25, -1.0, -0.5, 0.0, 0.5, 32767.0 / 32768.0]);
    }
    #[test]
    fn pcm_rms_distinguishes_loopback_mute_noise_from_quiet_audio() {
        assert!(is_silent(&[0.0, 0.00001, -0.00002]));
        assert!(!is_silent(&[0.0002, -0.0002]));
        assert!(!is_silent(&[]));
    }
    #[test]
    fn rejects_empty_capture_window() {
        assert!(RenderedAudio::start(0).is_err());
    }
    #[cfg(not(windows))]
    #[tokio::test]
    async fn unsupported_platform_reports_failure_instead_of_network_fallback() {
        let mut audio = RenderedAudio::start(3200).unwrap();
        assert!(
            audio
                .windows
                .recv()
                .await
                .unwrap()
                .unwrap_err()
                .contains("不支持")
        );
        audio.shutdown().await;
    }
}
