//! 已完成下载的本机回放服务。
//!
//! URL 只包含随机令牌与一次性 grant，不包含文件路径；每次请求都重新校验文件
//! 仍位于该条目的目录内。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use rlive_stream_proxy::local_http::{self, request_header};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::DownloadError;
use crate::paths::{is_mp4_file, validated_file};

#[derive(Clone)]
struct PlaybackGrant {
    item_id: String,
    file: PathBuf,
}

struct PlaybackServerInner {
    token: String,
    base_url: String,
    grants: Arc<Mutex<HashMap<String, PlaybackGrant>>>,
    shutdown: watch::Sender<bool>,
    task: JoinHandle<()>,
}

pub(crate) struct PlaybackServer {
    root: PathBuf,
    state: Mutex<Option<PlaybackServerInner>>,
}

impl PlaybackServer {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self {
            root,
            state: Mutex::new(None),
        }
    }

    pub(crate) async fn url(&self, item_id: &str, file: &Path) -> Result<String, DownloadError> {
        {
            let state = self
                .state
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(server) = state.as_ref() {
                return server.register(item_id, file);
            }
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|_| DownloadError::new("download_playback_error", "启动下载回放服务失败"))?;
        let port = listener
            .local_addr()
            .map_err(|_| DownloadError::new("download_playback_error", "读取回放端口失败"))?
            .port();
        let token = Uuid::new_v4().simple().to_string();
        let base_url = format!("http://127.0.0.1:{port}");
        let grants = Arc::new(Mutex::new(HashMap::new()));
        let (shutdown, receiver) = watch::channel(false);
        let root = self.root.clone();
        let task_grants = grants.clone();
        let task_token = token.clone();
        let task = tokio::spawn(async move {
            run_playback_server(listener, root, task_grants, task_token, receiver).await;
        });

        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if state.is_none() {
            *state = Some(PlaybackServerInner {
                token,
                base_url,
                grants,
                shutdown,
                task,
            });
        } else {
            let _ = shutdown.send(true);
            task.abort();
        }
        state
            .as_ref()
            .expect("playback server installed")
            .register(item_id, file)
    }

    pub(crate) fn revoke(&self, item_id: &str) {
        let state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(server) = state.as_ref() {
            server
                .grants
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .retain(|_, grant| grant.item_id != item_id);
        }
    }

    fn stop(&self) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(server) = state.take() {
            let _ = server.shutdown.send(true);
            server.task.abort();
        }
    }
}

impl PlaybackServerInner {
    fn register(&self, item_id: &str, file: &Path) -> Result<String, DownloadError> {
        let mut grants = self
            .grants
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some((grant, _)) = grants
            .iter()
            .find(|(_, grant)| grant.item_id == item_id && grant.file == file)
        {
            return Ok(format!("{}/{}/{}", self.base_url, self.token, grant));
        }
        grants.retain(|_, grant| grant.item_id != item_id);
        let grant = Uuid::new_v4().simple().to_string();
        grants.insert(
            grant.clone(),
            PlaybackGrant {
                item_id: item_id.to_string(),
                file: file.to_path_buf(),
            },
        );
        Ok(format!("{}/{}/{}", self.base_url, self.token, grant))
    }
}

impl Drop for PlaybackServer {
    fn drop(&mut self) {
        self.stop();
    }
}

async fn run_playback_server(
    listener: TcpListener,
    root: PathBuf,
    grants: Arc<Mutex<HashMap<String, PlaybackGrant>>>,
    token: String,
    mut shutdown: watch::Receiver<bool>,
) {
    loop {
        tokio::select! {
            changed = shutdown.changed() => {
                if changed.is_ok() && *shutdown.borrow() {
                    break;
                }
            }
            accepted = listener.accept() => match accepted {
                Ok((mut socket, _)) => {
                    let root = root.clone();
                    let grants = grants.clone();
                    let token = token.clone();
                    tokio::spawn(async move {
                        let _ = handle_playback_client(&mut socket, &root, &grants, &token).await;
                    });
                }
                Err(_) => break,
            },
        }
    }
}

async fn handle_playback_client(
    socket: &mut TcpStream,
    root: &Path,
    grants: &Arc<Mutex<HashMap<String, PlaybackGrant>>>,
    token: &str,
) -> Result<(), String> {
    let head = local_http::read_request_head(socket, local_http::MAX_REQUEST_HEAD_BYTES)
        .await
        .map_err(|error| error.to_string())?;
    let Some(head) = head.filter(|head| !head.is_empty()) else {
        return Ok(());
    };
    let head = String::from_utf8_lossy(&head);
    let (method, target) = local_http::request_line(&head);
    if local_http::answer_method_preflight(socket, method)
        .await
        .map_err(|error| error.to_string())?
    {
        return Ok(());
    }
    let path = target.split_once('?').map_or(target, |(path, _)| path);
    let mut components = path.trim_start_matches('/').split('/');
    if components.next() != Some(token) {
        local_http::write_simple_response(socket, 404, "Not Found", "").await?;
        return Ok(());
    }
    let Some(grant_id) = components.next() else {
        local_http::write_simple_response(socket, 404, "Not Found", "").await?;
        return Ok(());
    };
    if components.next().is_some() {
        local_http::write_simple_response(socket, 404, "Not Found", "").await?;
        return Ok(());
    }
    let Some(grant) = grants
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(grant_id)
        .cloned()
    else {
        local_http::write_simple_response(socket, 404, "Not Found", "").await?;
        return Ok(());
    };
    let Ok(file) = validated_file(root, &grant.item_id, &grant.file, is_mp4_file) else {
        local_http::write_simple_response(socket, 404, "Not Found", "").await?;
        return Ok(());
    };
    local_http::serve_file(
        socket,
        method == "HEAD",
        &file,
        request_header(&head, "range"),
    )
    .await
}
