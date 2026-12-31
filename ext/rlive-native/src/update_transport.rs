use std::time::Duration;

use nsh_core::runtime::UpdaterSink;
use reqwest::{Client, StatusCode, header};
use rlive_settings::model::{AppSettings, GithubProxy};

pub(super) fn get(url: &str, from: u64, sink: UpdaterSink<'_>) -> Result<(), String> {
    let (route, proxy) = match crate::settings::configured_preserved_settings() {
        Ok(settings) => (settings.proxy_route(), settings.github_proxy),
        Err(_) => (AppSettings::default().proxy_route(), GithubProxy::Off),
    };
    let client = route
        .apply_to_client(
            Client::builder()
                .https_only(true)
                .referer(false)
                .no_gzip()
                .no_brotli()
                .no_deflate()
                .no_zstd()
                .user_agent("rLiveN")
                .connect_timeout(Duration::from_secs(8))
                .read_timeout(Duration::from_secs(30)),
        )
        .and_then(|builder| builder.build())
        .map_err(|_| "无法初始化更新连接")?;
    let urls = std::iter::once(url.to_owned()).chain(proxy.fallbacks(url));
    crate::network::runtime()?.block_on(download(&client, urls, from, sink))
}

async fn download(
    client: &Client,
    urls: impl Iterator<Item = String>,
    from: u64,
    sink: UpdaterSink<'_>,
) -> Result<(), String> {
    let mut error = "无法连接更新服务器".to_owned();
    for url in urls {
        let mut request = client.get(url).header(header::ACCEPT_ENCODING, "identity");
        if from > 0 {
            request = request.header(header::RANGE, format!("bytes={from}-"));
        }
        let mut response = match request.send().await {
            Ok(response) => response,
            Err(_) => {
                error = "无法连接更新服务器".into();
                continue;
            }
        };
        let (mut offset, total) = match response.status() {
            StatusCode::OK => (0, response.content_length()),
            StatusCode::RANGE_NOT_SATISFIABLE if from > 0 => return Ok(()),
            StatusCode::PARTIAL_CONTENT if from > 0 => {
                let Some(total) = range_total(response.headers(), from) else {
                    error = "更新服务器返回的续传范围无效".into();
                    continue;
                };
                (from, Some(total))
            }
            status => {
                error = format!("HTTP {}", status.as_u16());
                continue;
            }
        };
        let Ok(Some(mut chunk)) = response.chunk().await else {
            error = "未收到更新数据".into();
            continue;
        };
        loop {
            sink(offset, &chunk, total)?;
            offset += chunk.len() as u64;
            match response.chunk().await {
                Ok(Some(next)) => chunk = next,
                Ok(None) => return Ok(()),
                Err(_) => return Err("更新下载中断".into()),
            }
        }
    }
    Err(error)
}

fn range_total(headers: &header::HeaderMap, from: u64) -> Option<u64> {
    let value = headers.get(header::CONTENT_RANGE)?.to_str().ok()?;
    let (range, total) = value.strip_prefix("bytes ")?.split_once('/')?;
    let (start, end) = range.split_once('-')?;
    let start = start.parse::<u64>().ok()?;
    let end = end.parse::<u64>().ok()?;
    let total = total.parse::<u64>().ok()?;
    if start != from || start > end || end >= total {
        return None;
    }
    if let Some(length) = headers.get(header::CONTENT_LENGTH)
        && length.to_str().ok()?.parse::<u64>().ok()? != end - start + 1
    {
        return None;
    }
    Some(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    fn serve(body: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut request = String::new();
            let mut reader = BufReader::new(&socket);
            while !request.ends_with("\r\n\r\n") {
                assert_ne!(reader.read_line(&mut request).unwrap(), 0);
            }
            let headers = request.to_ascii_lowercase();
            assert!(headers.contains("range: bytes=3-\r\n"));
            assert!(headers.contains("accept-encoding: identity\r\n"));
            write!(socket, "HTTP/1.1 {body}").unwrap();
        });
        url
    }

    #[tokio::test]
    async fn retries_failed_sources_and_resumes_at_the_requested_byte() {
        let urls = [
            serve("502 Bad Gateway\r\nContent-Length: 0\r\n\r\n"),
            serve(
                "206 Partial Content\r\nContent-Range: bytes 0-2/6\r\nContent-Length: 3\r\n\r\nbad",
            ),
            serve(
                "206 Partial Content\r\nContent-Range: bytes 3-5/6\r\nContent-Length: 3\r\n\r\ndef",
            ),
        ];
        let client = Client::builder().no_proxy().build().unwrap();
        let mut data = Vec::new();
        download(&client, urls.into_iter(), 3, &mut |offset, bytes, total| {
            assert_eq!(offset, data.len() as u64 + 3);
            assert_eq!(total, Some(6));
            data.extend_from_slice(bytes);
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(data, b"def");
    }

    #[tokio::test]
    async fn ignored_range_restarts_at_zero_and_sink_error_stops_fallback() {
        let url = serve("200 OK\r\nContent-Length: 6\r\n\r\nabcdef");
        let urls = std::iter::once(url).chain(std::iter::once_with(|| panic!("意外回退")));
        let client = Client::builder().no_proxy().build().unwrap();
        let result = download(&client, urls, 3, &mut |offset, _, total| {
            assert_eq!((offset, total), (0, Some(6)));
            Err("取消".into())
        })
        .await;
        assert_eq!(result, Err("取消".into()));
    }
}
