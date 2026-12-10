use std::collections::HashMap;
use std::future::Future;
use std::sync::{Mutex, MutexGuard};

use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::JoinHandle;

struct ActiveListener<T> {
    metadata: T,
    shutdown: watch::Sender<bool>,
    task: JoinHandle<()>,
}

impl<T> Drop for ActiveListener<T> {
    fn drop(&mut self) {
        if self.shutdown.send(true).is_err() {
            self.task.abort();
        }
    }
}

struct State<T> {
    active: HashMap<String, ActiveListener<T>>,
    pending: HashMap<String, u64>,
    stopping: Vec<SessionEnd>,
    generation: u64,
    sealed: bool,
}

impl<T> State<T> {
    fn retire(&mut self, listeners: impl IntoIterator<Item = ActiveListener<T>>) {
        self.stopping.retain(|end| !end.shutdown.is_closed());
        self.stopping
            .extend(listeners.into_iter().filter_map(|listener| {
                (!listener.shutdown.is_closed()).then(|| SessionEnd {
                    shutdown: listener.shutdown.clone(),
                })
            }));
    }
}

/// 某个已安装监听器的一次性结束通知。
///
/// 监听任务自然结束后 `ActiveListener` 仍会保留到显式停止，因此这里通过
/// 克隆关闭信号来等待任务释放唯一的 receiver，而不是只看会话表是否仍在。
pub(crate) struct SessionEnd {
    shutdown: watch::Sender<bool>,
}

impl SessionEnd {
    pub(crate) async fn wait(self) {
        self.shutdown.closed().await;
    }
}

/// 各播放器的回环监听器按会话独立更换、停止。
pub struct RelaySessions<T>(Mutex<State<T>>);

impl<T> Default for RelaySessions<T> {
    fn default() -> Self {
        Self(Mutex::new(State {
            active: HashMap::new(),
            pending: HashMap::new(),
            stopping: Vec::new(),
            generation: 0,
            sealed: false,
        }))
    }
}

impl<T> RelaySessions<T> {
    fn state(&self) -> MutexGuard<'_, State<T>> {
        self.0.lock().unwrap_or_else(|poison| poison.into_inner())
    }

    pub fn stop_all(&self) {
        let mut state = self.state();
        state.pending.clear();
        let listeners = std::mem::take(&mut state.active);
        state.retire(listeners.into_values());
    }

    pub fn stop(&self, owner: &str) -> bool {
        let mut state = self.state();
        let pending = state.pending.remove(owner).is_some();
        let active = state.active.remove(owner);
        let removed = active.is_some() || pending;
        state.retire(active);
        removed
    }

    /// 原子封口并移除全部会话：之后拒绝任何新预订。
    ///
    /// 返回已安装监听器的一次性结束通知；待安装预订会被直接取消。调用方
    /// 应在释放会话表锁后等待这些通知，确认任务和其资源均已释放。
    pub(crate) fn close_all(&self) -> Vec<SessionEnd> {
        let mut state = self.state();
        state.sealed = true;
        state.pending.clear();
        let listeners = std::mem::take(&mut state.active);
        state.retire(listeners.into_values());
        std::mem::take(&mut state.stopping)
    }

    pub fn metadata(&self, owner: &str) -> Option<T>
    where
        T: Clone,
    {
        self.state()
            .active
            .get(owner)
            .map(|active| active.metadata.clone())
    }

    pub(crate) fn active_metadata(&self, owner: &str) -> Option<T>
    where
        T: Clone,
    {
        self.state()
            .active
            .get(owner)
            .filter(|active| !active.shutdown.is_closed())
            .map(|active| active.metadata.clone())
    }

    /// 返回监听器的一次性结束通知；未知或已移除的会话返回 `None`。
    ///
    /// 只克隆 `watch::Sender` 并在这里释放会话表锁，等待期间不会跨 `await`
    /// 持有 `Mutex`。已经结束但尚未显式停止的会话会立即返回。
    pub(crate) fn end(&self, owner: &str) -> Option<SessionEnd> {
        self.state().active.get(owner).map(|active| SessionEnd {
            shutdown: active.shutdown.clone(),
        })
    }

    pub async fn bind(&self, owner: &str) -> std::io::Result<PendingListener<'_, T>> {
        let generation = {
            let mut state = self.state();
            if state.sealed {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::ConnectionAborted,
                    "媒体中继已退出",
                ));
            }
            state.generation = state.generation.wrapping_add(1);
            let generation = state.generation;
            state.pending.insert(owner.to_owned(), generation);
            generation
        };
        let reservation = Reservation {
            sessions: self,
            owner: owner.to_owned(),
            generation,
        };
        let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
        let port = listener.local_addr()?.port();
        {
            let state = self.state();
            if state.sealed || state.pending.get(owner) != Some(&generation) {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::ConnectionAborted,
                    "媒体中继已退出",
                ));
            }
        }
        Ok(PendingListener {
            reservation,
            listener,
            port,
        })
    }
}

struct Reservation<'a, T> {
    sessions: &'a RelaySessions<T>,
    owner: String,
    generation: u64,
}

impl<T> Drop for Reservation<'_, T> {
    fn drop(&mut self) {
        let mut state = self.sessions.state();
        if state.pending.get(&self.owner) == Some(&self.generation) {
            state.pending.remove(&self.owner);
        }
    }
}

/// 构建上游客户端期间仍保留旧监听器。放弃或取消准备操作会释放此次预订。
pub struct PendingListener<'a, T> {
    reservation: Reservation<'a, T>,
    listener: TcpListener,
    port: u16,
}

impl<T> PendingListener<'_, T> {
    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    /// 返回活动入口；预订被关闭或替代时不启动任务并返回 `None`。
    pub fn install<F>(
        self,
        metadata: T,
        serve: impl FnOnce(TcpListener, watch::Receiver<bool>) -> F,
    ) -> Option<String>
    where
        F: Future<Output = ()> + Send + 'static,
    {
        let url = format!("{}/live", self.origin());
        let reservation = &self.reservation;
        let mut state = reservation.sessions.state();
        if state.pending.get(&reservation.owner) != Some(&reservation.generation) {
            return None;
        }
        let (shutdown, receiver) = watch::channel(false);
        let task = tokio::spawn(serve(self.listener, receiver));
        let previous = state.active.insert(
            reservation.owner.clone(),
            ActiveListener {
                metadata,
                shutdown,
                task,
            },
        );
        state.retire(previous);
        state.pending.remove(&reservation.owner);
        Some(url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;
    use tokio::sync::{Notify, oneshot};
    use tokio::time::{Duration, timeout};

    fn install(pending: PendingListener<'_, u8>, value: u8) -> (String, oneshot::Receiver<()>) {
        let (stopped, done) = oneshot::channel();
        let url = pending
            .install(value, move |listener, mut shutdown| async move {
                loop {
                    tokio::select! {
                        _ = shutdown.changed() => break,
                        result = listener.accept() => {
                            let (mut stream, _) = result.unwrap();
                            stream.write_u8(value).await.unwrap();
                        }
                    }
                }
                drop(listener);
                stopped.send(()).ok();
            })
            .unwrap();
        (url, done)
    }

    async fn read_byte(url: &str) -> std::io::Result<u8> {
        let address = url
            .strip_prefix("http://")
            .unwrap()
            .strip_suffix("/live")
            .unwrap();
        TcpStream::connect(address).await?.read_u8().await
    }

    #[tokio::test]
    async fn replacing_one_listener_revokes_only_its_old_endpoint() {
        let sessions = RelaySessions::default();
        let (old, old_stopped) = install(sessions.bind("preview").await.unwrap(), 1);
        let (other, other_stopped) = install(sessions.bind("other").await.unwrap(), 2);
        let stale = sessions.bind("preview").await.unwrap();
        let current = sessions.bind("preview").await.unwrap();
        assert!(
            stale
                .install(9, |_, _| -> std::future::Ready<()> {
                    panic!("过期预订不应创建任务")
                })
                .is_none()
        );
        assert_eq!(read_byte(&old).await.unwrap(), 1);
        let (new, new_stopped) = install(current, 3);
        timeout(Duration::from_secs(3), old_stopped)
            .await
            .unwrap()
            .unwrap();
        assert!(read_byte(&old).await.is_err());
        assert_eq!(read_byte(&new).await.unwrap(), 3);
        assert!(sessions.stop("preview"));
        timeout(Duration::from_secs(3), new_stopped)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(read_byte(&other).await.unwrap(), 2);
        sessions.stop_all();
        timeout(Duration::from_secs(3), other_stopped)
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn end_notifies_once_and_reports_an_already_ended_session() {
        let sessions = RelaySessions::default();
        let finish = Arc::new(Notify::new());
        let signal = finish.clone();
        let installed = sessions.bind("preview").await.unwrap().install(
            (),
            move |listener, shutdown| async move {
                signal.notified().await;
                drop(listener);
                drop(shutdown);
            },
        );
        assert!(installed.is_some());

        assert!(sessions.end("missing").is_none());
        let early = sessions.end("preview").unwrap();
        assert!(
            timeout(Duration::from_millis(25), early.wait())
                .await
                .is_err()
        );

        let waiting = sessions.end("preview").unwrap();
        finish.notify_one();
        timeout(Duration::from_secs(3), waiting.wait())
            .await
            .unwrap();

        let already_ended = sessions.end("preview").unwrap();
        timeout(Duration::from_millis(100), already_ended.wait())
            .await
            .unwrap();
        assert!(sessions.active_metadata("preview").is_none());
        assert!(sessions.metadata("preview").is_some());

        sessions.stop("preview");
        assert!(sessions.end("preview").is_none());
        assert!(sessions.metadata("preview").is_none());
    }

    #[tokio::test]
    async fn close_all_seals_new_binds_and_waits_for_active_and_stopping_sessions() {
        let sessions = RelaySessions::default();
        let (url, stopped) = install(sessions.bind("active").await.unwrap(), 1);
        let pending = sessions.bind("pending").await.unwrap();
        let finish = Arc::new(Notify::new());
        let cleanup = finish.clone();
        sessions
            .bind("stopping")
            .await
            .unwrap()
            .install(3, move |listener, mut shutdown| async move {
                let _ = shutdown.changed().await;
                drop(listener);
                cleanup.notified().await;
                drop(shutdown);
            })
            .unwrap();
        assert!(sessions.stop("stopping"));

        let ends = sessions.close_all();
        assert_eq!(ends.len(), 2);
        assert!(
            pending
                .install(2, |_, _| -> std::future::Ready<()> {
                    panic!("封口后不应创建任务")
                })
                .is_none()
        );
        assert!(sessions.bind("late").await.is_err());

        timeout(Duration::from_secs(3), stopped)
            .await
            .unwrap()
            .unwrap();
        finish.notify_one();
        for end in ends {
            timeout(Duration::from_secs(3), end.wait()).await.unwrap();
        }
        assert!(read_byte(&url).await.is_err());
        assert!(sessions.active_metadata("active").is_none());
    }
}
