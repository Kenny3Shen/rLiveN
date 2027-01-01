use super::{Bounds, Message, Session, graphics::Graphics, now_ms};
use nsh_platform_windows::ComponentContext;
use rlive_danmaku_engine::{Renderer, Viewport};
use std::{
    sync::mpsc::{self, Receiver, Sender},
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::{E_FAIL, HANDLE, WAIT_OBJECT_0},
        Graphics::Dxgi::IDXGISwapChain1,
        System::{
            Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize},
            Threading::{
                CREATE_WAITABLE_TIMER_HIGH_RESOLUTION, CreateWaitableTimerExW, SetWaitableTimer,
                TIMER_ALL_ACCESS, WaitForSingleObject,
            },
        },
    },
    core::{Owned, Result},
};

struct Com;

impl Drop for Com {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn receive(
    messages: &Receiver<Message>,
    deadline: Option<Instant>,
    timer: HANDLE,
) -> Result<Option<Message>> {
    let Some(deadline) = deadline else {
        return Ok(messages.recv().ok());
    };
    let wait = deadline.saturating_duration_since(Instant::now());
    if wait > Duration::from_millis(20) {
        return Ok(messages.recv_timeout(wait).ok());
    }
    if !wait.is_zero() {
        unsafe {
            let ticks = -(wait.as_nanos().div_ceil(100) as i64);
            SetWaitableTimer(timer, &ticks, 0, None, None, false)?;
            if WaitForSingleObject(timer, 200) != WAIT_OBJECT_0 {
                return Err(E_FAIL.into());
            }
        }
    }
    Ok(None)
}

#[derive(Default)]
struct Worker {
    session: Session,
    configured: bool,
    bounds: Bounds,
    graphics: Option<Graphics>,
    errors: usize,
}

impl Worker {
    fn apply(&mut self, message: Message) -> Result<()> {
        let valid = match message {
            Message::Bounds(bounds) => {
                self.bounds = bounds;
                if bounds.pixels != (0, 0) {
                    self.session.engine.set_viewport(Viewport {
                        width: bounds.pixels.0 as f32 / bounds.density,
                        height: bounds.pixels.1 as f32 / bounds.density,
                        density: bounds.density,
                        ..Viewport::default()
                    });
                }
                true
            }
            Message::Prop(name, value) => {
                self.configured |= name == "config" && value.is_some();
                self.session.set_prop(&name, value.as_ref())
            }
            Message::Command(name, args) => {
                self.configured = true;
                self.session.command(&name, &args)
            }
        };
        if valid { Ok(()) } else { Err(E_FAIL.into()) }
    }

    fn drain(&mut self, messages: &Receiver<Message>) -> Result<bool> {
        loop {
            match messages.try_recv() {
                Ok(message) => self.apply(message)?,
                Err(mpsc::TryRecvError::Disconnected) => return Ok(false),
                Err(mpsc::TryRecvError::Empty) => return Ok(true),
            }
        }
    }

    fn schedule(&mut self, result: Result<Option<Instant>>) -> Result<Option<Instant>> {
        match result {
            Ok(next) => {
                self.errors = 0;
                Ok(next)
            }
            Err(error) => {
                self.session.engine.record_render_error();
                self.errors += 1;
                if self.errors >= 3 {
                    return Err(error);
                }
                self.session.engine.invalidate_layout();
                self.graphics = None;
                Ok(Some(Instant::now() + Duration::from_millis(50)))
            }
        }
    }

    fn draw(
        &mut self,
        ctx: &ComponentContext,
        output: &Sender<IDXGISwapChain1>,
    ) -> Result<Option<Instant>> {
        let is_new = self.graphics.is_none();
        let device = match &mut self.graphics {
            Some(device) => device,
            None => self.graphics.insert(Graphics::new(self.bounds)?),
        };
        device.prepare(self.bounds, &self.session)?;
        let start = Instant::now();
        let frame = self.session.engine.frame(now_ms(), &mut device.text);
        device.render(&frame)?;
        if is_new && output.send(device.chain.clone()).is_ok() {
            ctx.redraw();
        }
        Ok(frame.next_wake.and_then(|delay| start.checked_add(delay)))
    }
}

pub(super) fn run(
    ctx: &ComponentContext,
    messages: Receiver<Message>,
    output: Sender<IDXGISwapChain1>,
) -> Result<()> {
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
    let _com = Com;
    let timer = unsafe {
        Owned::new(CreateWaitableTimerExW(
            None,
            None,
            CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,
            TIMER_ALL_ACCESS.0,
        )?)
    };
    let mut worker = Worker::default();
    let mut deadline = None;
    loop {
        if let Some(message) = receive(&messages, deadline, *timer)? {
            worker.apply(message)?;
        }
        if !worker.drain(&messages)? {
            return Ok(());
        }
        if !worker.configured || worker.bounds.pixels == (0, 0) {
            deadline = None;
            continue;
        }
        let result = worker.draw(ctx, &output);
        deadline = worker.schedule(result)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_resets_the_consecutive_error_budget() {
        let mut worker = Worker::default();
        let failure = || Err(E_FAIL.into());
        assert!(worker.schedule(failure()).unwrap().is_some());
        assert!(worker.schedule(Ok(None)).unwrap().is_none());
        assert!(worker.schedule(failure()).unwrap().is_some());
        assert!(worker.schedule(failure()).unwrap().is_some());
        assert!(worker.schedule(failure()).is_err());
        assert_eq!(worker.session.engine.stats().render_errors, 4);
    }

    #[test]
    fn dropping_the_view_stops_the_worker_before_another_frame() {
        let (input, messages) = mpsc::sync_channel(1);
        let mut worker = Worker::default();
        assert!(worker.drain(&messages).unwrap());
        assert!(input.send(Message::Bounds(Bounds::default())).is_ok());
        drop(input);
        assert!(!worker.drain(&messages).unwrap());
    }
}
