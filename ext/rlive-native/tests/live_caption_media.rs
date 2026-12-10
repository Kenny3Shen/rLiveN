#![cfg(windows)]

use std::net::Ipv4Addr;
use std::path::PathBuf;
use std::time::Duration;

use reqwest::header::HeaderMap;
use rlive_native::{LiveCaptions, close_media, open_media};
use rlive_settings::proxy::ProxyRoute;
use rlive_stream_proxy::{MediaFormat, local_http};
use tokio::net::TcpListener;
use tokio::time::{sleep, timeout};
use url::Url;

#[tokio::test(flavor = "multi_thread")]
#[ignore = "需要 Windows、本地合成语音 HLS、FFmpeg 和已下载的 CrispASR 模型资产"]
async fn transcribes_owned_relay_and_stops_on_windows() {
    let directory =
        PathBuf::from(std::env::var_os("RLIVE_ASR_TEST_MEDIA_DIR").expect("缺少合成语音样片目录"));
    assert!(directory.join("index.m3u8").is_file(), "缺少 HLS 样片");
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .expect("无法监听样片端口");
    let address = listener.local_addr().expect("无法读取样片端口");
    let source = Url::parse(&format!("http://{address}/index.m3u8")).expect("样片地址无效");
    let upstream = tokio::spawn(serve_sample_media(listener, directory));

    let player_url = open_media(
        &ProxyRoute::Direct,
        source,
        MediaFormat::Hls,
        HeaderMap::new(),
    )
    .await
    .expect("无法打开样片中继");
    let session = LiveCaptions::start(player_url.clone())
        .await
        .expect("无法开启实机字幕");
    let mut wrong_port = Url::parse(&player_url).expect("中继地址无效");
    wrong_port
        .set_port(Some(if wrong_port.port() == Some(1) { 2 } else { 1 }))
        .expect("无法构造非会话端口");
    if let Ok(unexpected) = LiveCaptions::start(wrong_port.to_string()).await {
        let _ = LiveCaptions::stop(unexpected).await;
        close_media(&player_url);
        panic!("非会话端口不应启动字幕");
    }
    assert!(
        LiveCaptions::snapshot(session.clone()).await.is_ok(),
        "无效地址不应停止当前字幕会话"
    );

    let transcript = timeout(Duration::from_secs(60), async {
        loop {
            let snapshot = LiveCaptions::snapshot(session.clone()).await?;
            if snapshot.state == "failed" {
                return Err(snapshot.message.unwrap_or_else(|| "识别失败".into()));
            }
            if snapshot.state == "listening"
                && let Some(text) = snapshot.text
                && text.to_ascii_lowercase().contains("windows")
            {
                return Ok(text);
            }
            sleep(Duration::from_millis(200)).await;
        }
    })
    .await;

    let stopped = LiveCaptions::stop(session.clone()).await;
    let snapshot_after_stop = LiveCaptions::snapshot(session).await;
    close_media(&player_url);
    upstream.abort();

    stopped.expect("无法释放字幕会话");
    assert!(snapshot_after_stop.is_err(), "停止后不应保留旧字幕快照");
    let text = transcript
        .expect("真实语音识别超时")
        .expect("没有识别到真实语音");
    println!("识别到合成语音：{text}");
}

async fn serve_sample_media(listener: TcpListener, directory: PathBuf) {
    while let Ok((mut socket, _)) = listener.accept().await {
        let Ok(Some(bytes)) =
            local_http::read_request_head(&mut socket, local_http::MAX_REQUEST_HEAD_BYTES).await
        else {
            continue;
        };
        let head = String::from_utf8_lossy(&bytes);
        let (method, target) = local_http::request_line(&head);
        let file_name = target.trim_start_matches('/');
        if !matches!(method, "GET" | "HEAD")
            || !(file_name == "index.m3u8" || file_name.ends_with(".ts"))
            || !file_name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
        {
            continue;
        }
        let range = head
            .lines()
            .filter_map(|line| line.split_once(':'))
            .find_map(|(name, value)| name.eq_ignore_ascii_case("range").then_some(value.trim()));
        let _ = local_http::serve_file(
            &mut socket,
            method == "HEAD",
            &directory.join(file_name),
            range,
        )
        .await;
    }
}
