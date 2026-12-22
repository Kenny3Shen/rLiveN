use std::cmp::Ordering;
use std::time::Duration;

use reqwest::{Client, StatusCode};
use semver::Version;
use serde::Deserialize;

const LATEST_RELEASE_URL: &str = "https://api.github.com/repos/Kenny3Shen/rLiveN/releases/latest";
const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_RESPONSE_BYTES: usize = 512 * 1024;
const INVALID_RESPONSE: &str = "检查更新返回的信息无效，请稍后重试";
const INVALID_CURRENT_VERSION: &str = "当前应用版本号无效，无法检查更新";
const REQUEST_USER_AGENT: &str = "rLiveN";

#[derive(Deserialize)]
struct LatestRelease {
    tag_name: String,
    draft: bool,
    prerelease: bool,
}

pub(crate) async fn check_for_update(current_version: &str) -> Result<Option<String>, String> {
    let current =
        Version::parse(current_version).map_err(|_| INVALID_CURRENT_VERSION.to_owned())?;
    crate::run_network(async move {
        let route = tokio::task::spawn_blocking(crate::settings::configured_proxy_route)
            .await
            .map_err(|_| "无法读取检查更新的代理设置".to_owned())?
            .map_err(|error| format!("无法读取检查更新的代理设置：{}", error.message()))?;
        let client = crate::client_for_route(&route).map_err(|error| error.message)?;
        request_latest_release(&client, LATEST_RELEASE_URL, &current).await
    })
    .await
}

async fn request_latest_release(
    client: &Client,
    endpoint: &str,
    current: &Version,
) -> Result<Option<String>, String> {
    tokio::time::timeout(TIMEOUT, async {
        let mut response = client
            .get(endpoint)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .header(reqwest::header::USER_AGENT, REQUEST_USER_AGENT)
            .send()
            .await
            .map_err(request_error)?;
        if !response.status().is_success() {
            return Err(status_error(response.status()));
        }
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(request_error)? {
            if body.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
                return Err(INVALID_RESPONSE.to_owned());
            }
            body.extend_from_slice(&chunk);
        }
        newer_release(current, &body)
    })
    .await
    .map_err(|_| "检查更新超时，请稍后重试".to_owned())?
}

fn newer_release(current: &Version, payload: &[u8]) -> Result<Option<String>, String> {
    let release: LatestRelease =
        serde_json::from_slice(payload).map_err(|_| INVALID_RESPONSE.to_owned())?;
    if release.draft || release.prerelease {
        return Err(INVALID_RESPONSE.to_owned());
    }
    let latest = parse_release_tag(&release.tag_name)?;
    Ok((latest.cmp_precedence(current) == Ordering::Greater).then_some(release.tag_name))
}

fn parse_release_tag(tag: &str) -> Result<Version, String> {
    let version = tag
        .strip_prefix('v')
        .and_then(|version| Version::parse(version).ok())
        .ok_or_else(|| INVALID_RESPONSE.to_owned())?;
    if !version.pre.is_empty() {
        return Err(INVALID_RESPONSE.to_owned());
    }
    Ok(version)
}

fn request_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        "检查更新超时，请稍后重试".into()
    } else {
        "无法连接 GitHub，请检查网络或应用代理设置".into()
    }
}

fn status_error(status: StatusCode) -> String {
    match status {
        StatusCode::NOT_FOUND => "未找到已发布的 rLiveN 版本".into(),
        StatusCode::TOO_MANY_REQUESTS => "GitHub 请求过于频繁，请稍后重试".into(),
        _ => format!("检查更新暂时不可用（HTTP {}）", status.as_u16()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn current(version: &str) -> Version {
        Version::parse(version).unwrap()
    }

    #[test]
    fn newer_release_uses_semver_order() {
        let payload = br#"{"tag_name":"v1.10.0","draft":false,"prerelease":false}"#;
        assert_eq!(
            newer_release(&current("1.9.9"), payload).unwrap(),
            Some("v1.10.0".into())
        );
        assert_eq!(newer_release(&current("1.10.0"), payload).unwrap(), None);
        assert_eq!(newer_release(&current("2.0.0"), payload).unwrap(), None);
    }

    #[test]
    fn newer_release_ignores_build_metadata_when_comparing() {
        let same = br#"{"tag_name":"v1.2.0+remote","draft":false,"prerelease":false}"#;
        assert_eq!(newer_release(&current("1.2.0+local"), same).unwrap(), None);
        let newer = br#"{"tag_name":"v1.3.0+remote","draft":false,"prerelease":false}"#;
        assert_eq!(
            newer_release(&current("1.2.0+local"), newer).unwrap(),
            Some("v1.3.0+remote".into())
        );
    }

    #[test]
    fn newer_release_rejects_unpublished_or_invalid_tags() {
        for payload in [
            br#"{"tag_name":"1.2.0","draft":false,"prerelease":false}"#.as_slice(),
            br#"{"tag_name":"v01.2.0","draft":false,"prerelease":false}"#,
            br#"{"tag_name":"v1.2","draft":false,"prerelease":false}"#,
            br#"{"tag_name":"v1.2.0-beta.1","draft":false,"prerelease":false}"#,
            br#"{"tag_name":"v1.2.0","draft":true,"prerelease":false}"#,
            br#"{"tag_name":"v1.2.0","draft":false,"prerelease":true}"#,
            br#"{"tag_name":"v1.2.0","draft":false}"#,
            br#"{"tag_name":"v1.2.0","prerelease":false}"#,
            br#"{"tag_name":7,"draft":false,"prerelease":false}"#,
            br#"[]"#,
            br#"not json"#,
        ] {
            assert_eq!(
                newer_release(&current("1.0.0"), payload).unwrap_err(),
                INVALID_RESPONSE
            );
        }
    }

    #[tokio::test]
    async fn update_check_rejects_invalid_current_version() {
        assert_eq!(
            check_for_update("dev").await.unwrap_err(),
            INVALID_CURRENT_VERSION
        );
    }

    async fn json_response(
        body: &[u8],
        status: &str,
    ) -> (Client, String, tokio::task::JoinHandle<String>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let mut response = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        response.extend_from_slice(body);
        let server = tokio::spawn(async move {
            tokio::time::timeout(Duration::from_secs(3), async move {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = vec![0; 4096];
                let read = stream.read(&mut request).await.unwrap();
                stream.write_all(&response).await.unwrap();
                String::from_utf8_lossy(&request[..read]).into_owned()
            })
            .await
            .unwrap()
        });
        let client = Client::builder().no_proxy().build().unwrap();
        (client, format!("http://{address}/releases/latest"), server)
    }

    #[tokio::test]
    async fn request_queries_latest_release_with_github_headers() {
        let body = br#"{"tag_name":"v1.2.0","draft":false,"prerelease":false}"#;
        let (client, endpoint, server) = json_response(body, "200 OK").await;
        let result = request_latest_release(&client, &endpoint, &current("1.1.0")).await;
        assert_eq!(result.unwrap(), Some("v1.2.0".into()));
        let request = server.await.unwrap();
        assert!(request.starts_with("GET /releases/latest HTTP/1.1\r\n"));
        assert!(
            request
                .to_ascii_lowercase()
                .contains("accept: application/vnd.github+json\r\n")
        );
        assert!(
            request
                .to_ascii_lowercase()
                .contains("x-github-api-version: 2022-11-28\r\n")
        );
        assert!(
            request
                .to_ascii_lowercase()
                .contains("user-agent: rliven\r\n")
        );
    }

    #[tokio::test]
    async fn request_reports_github_http_errors() {
        let (client, endpoint, server) =
            json_response(br#"{"message":"Not Found"}"#, "404 Not Found").await;
        let result = request_latest_release(&client, &endpoint, &current("1.1.0")).await;
        let _ = server.await.unwrap();
        assert_eq!(result.unwrap_err(), "未找到已发布的 rLiveN 版本");
    }
}
