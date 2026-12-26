//! 用本机 HTTP 服务验证 IPTV 导出模块的 async 端到端行为。

use std::future::Future;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Wake, Waker};
use std::thread;
use std::time::Duration;

use rlive_history::test_support::{TempDir, create_database};
use rlive_native::{Iptv, IptvChannelCheck, PlaybackProtocol};
use rlive_settings::{
    SETTINGS_KEY,
    model::{AppSettings, ProxyMode},
};
use rusqlite::{Connection, params};

struct Response {
    status: u16,
    content_type: Option<&'static str>,
    content_range: Option<&'static str>,
    body: Vec<u8>,
}

impl Response {
    fn ok(content_type: &'static str, body: impl Into<Vec<u8>>) -> Self {
        Self {
            status: 200,
            content_type: Some(content_type),
            content_range: None,
            body: body.into(),
        }
    }

    fn status(status: u16) -> Self {
        Self {
            status,
            content_type: None,
            content_range: None,
            body: Vec::new(),
        }
    }
}

struct LocalServer {
    base_url: String,
    requests: Arc<Mutex<Vec<String>>>,
}

impl LocalServer {
    fn start(
        expected_requests: usize,
        route: impl Fn(&str, &str) -> Response + Send + 'static,
    ) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind local HTTP server");
        let address = listener.local_addr().expect("local address");
        let base_url = format!("http://{address}");
        let requests = Arc::new(Mutex::new(Vec::new()));
        let captured = requests.clone();
        let route_base = base_url.clone();

        thread::spawn(move || {
            for _ in 0..expected_requests {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
                let request = read_request(&mut stream);
                let path = request_path(&request).to_string();
                captured.lock().expect("request log").push(request);
                write_response(&mut stream, route(&path, &route_base));
            }
        });

        Self { base_url, requests }
    }

    fn requests(&self) -> Vec<String> {
        self.requests.lock().expect("request log").clone()
    }
}

fn save_proxy(connection: &Connection, mode: ProxyMode, proxy: Option<String>) {
    let settings = AppSettings {
        proxy_mode: mode,
        proxy,
        ..Default::default()
    };
    connection
        .execute(
            "INSERT OR REPLACE INTO settings_kv VALUES (?1, ?2)",
            params![SETTINGS_KEY, serde_json::to_string(&settings).unwrap()],
        )
        .unwrap();
}

fn run_in_isolated_profile() -> bool {
    let current = thread::current();
    let name = current.name().unwrap();
    if std::env::var("RLIVE_IPTV_TEST_CASE").as_deref() == Ok(name) {
        return false;
    }
    let directory = TempDir::new();
    let path = directory.path().join("rlive.db");
    let database = create_database(&path).unwrap();
    database
        .execute_batch("CREATE TABLE settings_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        .unwrap();
    save_proxy(&database, ProxyMode::Off, None);
    drop(database);
    let system = LocalServer::start(1, |_, _| {
        Response::ok(
            "audio/x-mpegurl",
            "#EXTM3U\n#EXTINF:-1,系统出口\nhttp://catalog.invalid/live.m3u8\n",
        )
    });
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", name, "--nocapture"])
        .env("RLIVE_IPTV_TEST_CASE", name)
        .env("RLIVE_DB_PATH", path)
        .env("http_proxy", &system.base_url)
        .env("HTTP_PROXY", &system.base_url)
        .env("no_proxy", "localhost")
        .env("NO_PROXY", "localhost")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    true
}

#[test]
fn saved_route_changes_apply_to_the_next_playlist_and_probe() {
    if run_in_isolated_profile() {
        return;
    }
    let database = Connection::open(std::env::var_os("RLIVE_DB_PATH").unwrap()).unwrap();
    let custom = LocalServer::start(2, |target, _| match target {
        "http://localhost/custom.m3u" => Response::ok(
            "audio/x-mpegurl",
            "#EXTM3U\n#EXTINF:-1,自定义出口\nhttp://localhost/probe.m3u8\n",
        ),
        "http://localhost/probe.m3u8" => Response::ok(
            "application/vnd.apple.mpegurl",
            "#EXTM3U\n#EXT-X-VERSION:3\n",
        ),
        _ => Response::status(404),
    });
    save_proxy(&database, ProxyMode::Custom, Some(custom.base_url.clone()));
    let channels = block_on(Iptv::load_playlist(
        "http://localhost/custom.m3u".into(),
        None,
    ))
    .unwrap();
    assert_eq!(channels[0].name, "自定义出口");
    let check = IptvChannelCheck {
        url: channels[0].url.clone(),
        user_agent: None,
        referer: None,
    };
    assert!(block_on(Iptv::check_channels(vec![check])).unwrap()[0].available);
    assert_eq!(custom.requests().len(), 2);

    save_proxy(&database, ProxyMode::Auto, None);
    let channels = block_on(Iptv::load_playlist(
        "http://catalog.invalid/auto.m3u".into(),
        None,
    ))
    .unwrap();
    assert_eq!(channels[0].name, "系统出口");
    save_proxy(&database, ProxyMode::Off, None);
    let direct = LocalServer::start(1, |target, _| {
        assert_eq!(target, "/direct.m3u");
        Response::ok("audio/x-mpegurl", "#EXTM3U\n#EXTINF:-1,直连\n/live.m3u8\n")
    });
    let url = format!("{}/direct.m3u", direct.base_url);
    let channels = block_on(Iptv::load_playlist(url.clone(), None)).unwrap();
    assert_eq!(channels[0].name, "直连");
    database
        .execute("UPDATE settings_kv SET value = '{}'", [])
        .unwrap();
    assert!(
        block_on(Iptv::load_playlist(url, None))
            .unwrap_err()
            .contains("settings_schema_unsupported")
    );
}

#[test]
fn same_url_does_not_reuse_cache_after_proxy_change() {
    if run_in_isolated_profile() {
        return;
    }
    let database = Connection::open(std::env::var_os("RLIVE_DB_PATH").unwrap()).unwrap();
    let proxy_a = LocalServer::start(1, |target, _| {
        assert_eq!(target, "http://localhost/same.m3u");
        Response::ok("audio/x-mpegurl", "#EXTM3U\n#EXTINF:-1,代理A\n/live.m3u8\n")
    });
    let proxy_b = LocalServer::start(1, |target, _| {
        assert_eq!(target, "http://localhost/same.m3u");
        Response::ok("audio/x-mpegurl", "#EXTM3U\n#EXTINF:-1,代理B\n/live.m3u8\n")
    });

    save_proxy(&database, ProxyMode::Custom, Some(proxy_a.base_url.clone()));
    let first = block_on(Iptv::load_playlist(
        "http://localhost/same.m3u".into(),
        None,
    ))
    .unwrap();
    assert_eq!(first[0].name, "代理A");

    save_proxy(&database, ProxyMode::Custom, Some(proxy_b.base_url.clone()));
    let second = block_on(Iptv::load_playlist(
        "http://localhost/same.m3u".into(),
        None,
    ))
    .unwrap();
    assert_eq!(second[0].name, "代理B");
    assert_eq!(proxy_a.requests().len(), 1);
    assert_eq!(proxy_b.requests().len(), 1);
}

#[tokio::test]
async fn mp4_preview_passes_a_range_request_through_the_saved_proxy() {
    if run_in_isolated_profile() {
        return;
    }
    let database = Connection::open(std::env::var_os("RLIVE_DB_PATH").unwrap()).unwrap();
    let upstream_url = "http://catalog.invalid/movie.mp4";
    let proxy = LocalServer::start(1, |target, _| {
        assert_eq!(target, "http://catalog.invalid/movie.mp4");
        Response {
            status: 206,
            content_type: Some("video/mp4"),
            content_range: Some("bytes 5-8/10"),
            body: b"5678".to_vec(),
        }
    });
    save_proxy(&database, ProxyMode::Custom, Some(proxy.base_url.clone()));
    let local_url = Iptv::open_preview(
        IptvChannelCheck {
            url: upstream_url.into(),
            user_agent: Some("PreviewAgent".into()),
            referer: Some("https://example.test/player".into()),
        },
        PlaybackProtocol::Native,
    )
    .await
    .unwrap();
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();
    let unregistered_url = reqwest::Url::parse(&local_url)
        .unwrap()
        .join("/other.mp4")
        .unwrap();
    assert_eq!(
        client.get(unregistered_url).send().await.unwrap().status(),
        404
    );
    assert!(proxy.requests().is_empty());

    let response = client
        .get(&local_url)
        .header("Range", "bytes=5-8")
        .header("If-Range", "\"known-version\"")
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 206);
    assert_eq!(response.headers()["content-range"], "bytes 5-8/10");
    assert_eq!(response.bytes().await.unwrap().as_ref(), b"5678");
    Iptv::close_preview(local_url);

    let requests = proxy.requests();
    assert_eq!(requests.len(), 1);
    for (name, value) in [
        ("Range", "bytes=5-8"),
        ("If-Range", "\"known-version\""),
        ("User-Agent", "PreviewAgent"),
        ("Referer", "https://example.test/player"),
    ] {
        assert_eq!(header(&requests[0], name).as_deref(), Some(value));
    }
}

#[tokio::test]
async fn load_playlist_parses_local_m3u_and_flattens_playback_headers() {
    if run_in_isolated_profile() {
        return;
    }
    let server = LocalServer::start(1, |path, base| {
        assert_eq!(path, "/list.m3u");
        Response::ok(
            "application/vnd.apple.mpegurl",
            format!(
                "#EXTM3U\n\
                 #EXTINF:-1 tvg-name=\"新闻频道\" tvg-logo=\"{base}/logo.png\" group-title=\"新闻\" http-user-agent=\"PlaylistAgent\" http-referrer=\"https://portal.example/watch\",备用名称\n\
                 /live/news.m3u8\n\
                 #EXTINF:-1,电影频道\n\
                 /live/movie.mp4\n"
            ),
        )
    });

    let channels = Iptv::load_playlist(format!("{}/list.m3u", server.base_url), None)
        .await
        .expect("load local playlist");

    assert_eq!(channels.len(), 2);
    let news = &channels[0];
    assert_eq!(news.id, "0");
    assert_eq!(news.name, "新闻频道");
    assert_eq!(news.group, "新闻");
    assert_eq!(news.url, format!("{}/live/news.m3u8", server.base_url));
    assert_eq!(news.logo, Some(format!("{}/logo.png", server.base_url)));
    assert_eq!(news.protocol, PlaybackProtocol::Hls);
    assert_eq!(news.user_agent.as_deref(), Some("PlaylistAgent"));
    assert_eq!(
        news.referer.as_deref(),
        Some("https://portal.example/watch")
    );

    let movie = &channels[1];
    assert_eq!(movie.id, "1");
    assert_eq!(movie.name, "电影频道");
    assert_eq!(movie.group, "未分组");
    assert_eq!(movie.protocol, PlaybackProtocol::Native);
    assert!(movie.user_agent.is_none());
    assert!(movie.referer.is_none());

    assert_eq!(server.requests().len(), 1);
}

#[test]
fn load_playlist_runs_on_a_host_executor_without_a_current_tokio_runtime() {
    if run_in_isolated_profile() {
        return;
    }
    let server = LocalServer::start(1, |path, _| {
        assert_eq!(path, "/plain.m3u");
        Response::ok(
            "application/vnd.apple.mpegurl",
            "#EXTM3U\n#EXTINF:-1,普通频道\n/live/plain.m3u8\n",
        )
    });

    let channels = block_on(Iptv::load_playlist(
        format!("{}/plain.m3u", server.base_url),
        None,
    ))
    .expect("load playlist without a current Tokio runtime");

    assert_eq!(channels.len(), 1);
    assert_eq!(channels[0].name, "普通频道");
    assert_eq!(
        channels[0].url,
        format!("{}/live/plain.m3u8", server.base_url)
    );
}

#[tokio::test]
async fn check_channels_probes_local_http_and_preserves_playback_headers() {
    if run_in_isolated_profile() {
        return;
    }
    let server = LocalServer::start(2, |path, _| match path {
        "/ok.m3u8" => Response::ok(
            "application/vnd.apple.mpegurl",
            "#EXTM3U\n#EXT-X-VERSION:3\n",
        ),
        "/missing.m3u8" => Response::status(404),
        _ => Response::status(404),
    });

    let ok_url = format!("{}/ok.m3u8", server.base_url);
    let missing_url = format!("{}/missing.m3u8", server.base_url);
    let results = Iptv::check_channels(vec![
        IptvChannelCheck {
            url: ok_url.clone(),
            user_agent: Some("CheckAgent".into()),
            referer: Some("https://site.example/player".into()),
        },
        IptvChannelCheck {
            url: missing_url.clone(),
            user_agent: None,
            referer: None,
        },
    ])
    .await
    .expect("check local channels");

    assert_eq!(results.len(), 2);
    let available = &results[0];
    assert_eq!(available.url, ok_url);
    assert!(available.available);
    assert_eq!(available.http_status, Some(200));
    assert!(available.message.is_none());
    assert!(available.latency_ms < 10_000);

    let missing = &results[1];
    assert_eq!(missing.url, missing_url);
    assert!(!missing.available);
    assert_eq!(missing.http_status, Some(404));
    assert!(
        missing
            .message
            .as_deref()
            .is_some_and(|message| message.contains("404")),
        "unexpected message: {:?}",
        missing.message
    );

    let requests = server.requests();
    assert_eq!(requests.len(), 2);
    let probe = requests
        .iter()
        .find(|request| request.starts_with("GET /ok.m3u8 "))
        .expect("available probe request");
    assert_eq!(header(probe, "user-agent").as_deref(), Some("CheckAgent"));
    assert_eq!(
        header(probe, "referer").as_deref(),
        Some("https://site.example/player")
    );
}

#[tokio::test]
async fn check_channels_keeps_the_existing_batch_limit() {
    if run_in_isolated_profile() {
        return;
    }
    let checks = (0..33)
        .map(|index| IptvChannelCheck {
            url: format!("http://127.0.0.1/{index}.m3u8"),
            user_agent: None,
            referer: None,
        })
        .collect();

    let error = Iptv::check_channels(checks)
        .await
        .expect_err("33 checks must be rejected before any request");
    assert!(
        error.contains("iptv_check_too_many_channels"),
        "unexpected error: {error}"
    );
}

fn read_request(stream: &mut TcpStream) -> String {
    let mut bytes = Vec::new();
    let mut chunk = [0_u8; 4096];
    while bytes.len() < 64 * 1024 {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                bytes.extend_from_slice(&chunk[..read]);
                if bytes.windows(4).any(|window| window == b"\r\n\r\n") {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

fn request_path(request: &str) -> &str {
    request
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or("/")
}

fn header(request: &str, name: &str) -> Option<String> {
    request.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim()
            .eq_ignore_ascii_case(name)
            .then(|| value.trim().to_string())
    })
}

fn write_response(stream: &mut TcpStream, response: Response) {
    let reason = match response.status {
        200 => "OK",
        206 => "Partial Content",
        404 => "Not Found",
        _ => "Error",
    };
    let mut head = format!(
        "HTTP/1.1 {} {}\r\nContent-Length: {}\r\nConnection: close\r\n",
        response.status,
        reason,
        response.body.len()
    );
    if let Some(content_type) = response.content_type {
        head.push_str(&format!("Content-Type: {content_type}\r\n"));
    }
    if let Some(content_range) = response.content_range {
        head.push_str(&format!("Content-Range: {content_range}\r\n"));
    }
    head.push_str("\r\n");
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(&response.body);
    let _ = stream.flush();
}

struct ThreadWaker(thread::Thread);

impl Wake for ThreadWaker {
    fn wake(self: Arc<Self>) {
        self.0.unpark();
    }

    fn wake_by_ref(self: &Arc<Self>) {
        self.0.unpark();
    }
}

/// 最小宿主 executor：只轮询传入的 future，不提供 Tokio 上下文。
fn block_on<F: Future>(future: F) -> F::Output {
    let waker = Waker::from(Arc::new(ThreadWaker(thread::current())));
    let mut context = Context::from_waker(&waker);
    let mut future = std::pin::pin!(future);
    loop {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(output) => return output,
            Poll::Pending => thread::park(),
        }
    }
}
