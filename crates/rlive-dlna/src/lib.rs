//! DLNA 投屏：SSDP 设备发现、AVTransport 控制与局域网流中继。
//!
//! 电视端渲染器自行拉流，无法携带各平台的 UA/Referer，也访问不到绑定在
//! `127.0.0.1` 的本机播放中继。因此投屏绑定前往设备所用的局域网接口，
//! 按投屏时登记的请求头回源拉流并转发给电视；HLS
//! 播放列表会把子地址改写为中继地址，保证分片请求同样经过中继。
//!
//! 中继只接受选中设备访问本次会话中登记的媒体资源。

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, UdpSocket as StdUdpSocket};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use futures_util::StreamExt;
use regex::Regex;
use reqwest::{Client, Url, header};
use rlive_live::{
    error::{AppError, AppResult},
    http_client,
};
use rlive_settings::proxy::ProxyRoute;
use rlive_stream_proxy::{hls, local_http};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::task::{JoinHandle, JoinSet};

const SSDP_MULTICAST_ADDR: &str = "239.255.255.250:1900";
/// SSDP 搜索窗口。多数渲染器在 MX 秒内响应，3 秒足够覆盖局域网。
const SSDP_SEARCH_WINDOW: Duration = Duration::from_secs(3);
const MAX_RESPONDERS: usize = 48;
const AVTRANSPORT_TYPE: &str = "urn:schemas-upnp-org:service:AVTransport:1";
const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";

// 设备描述 XML 与 SOAP 正文解析用的静态正则：模式固定，用 LazyLock 全进程只编译一次，
// 避免每次解析都重建正则。
static FRIENDLY_NAME_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<friendlyName[^>]*>([^<]+)</friendlyName>").unwrap());
static SERVICE_BLOCK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<service>(.*?)</service>").unwrap());
static CONTROL_URL_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<controlURL>\s*([^<\s]+)\s*</controlURL>").unwrap());

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DlnaDevice {
    /// SSDP 唯一服务名，用于去重。
    pub usn: String,
    /// 设备友好名称（来自设备描述 XML）。
    pub name: String,
    /// 设备描述文档地址；投屏时回传，控制请求以它为基准解析 controlURL。
    pub location: String,
}

#[derive(Debug, Serialize)]
pub struct DlnaCastStatus {
    pub device_name: String,
    pub title: String,
}

#[derive(Debug)]
struct ResolvedDevice {
    name: String,
    control_url: String,
    address: Ipv4Addr,
}

pub struct DlnaManager {
    session: Mutex<Option<CastSessionInner>>,
    control: tokio::sync::Mutex<()>,
    client: Option<Client>,
}

struct CastSessionInner {
    device_name: String,
    title: String,
    control_url: String,
    relay: RelayHandle,
}

impl Default for DlnaManager {
    fn default() -> Self {
        Self::new()
    }
}

fn dlna_error(message: impl Into<String>) -> AppError {
    AppError::new("dlna_error", message)
}

impl DlnaManager {
    pub fn new() -> Self {
        Self {
            session: Mutex::new(None),
            control: tokio::sync::Mutex::new(()),
            // 设备描述与 SOAP 都在局域网明文 HTTP 上完成；不启用 Cookie，
            // 也绝不复用带平台登录态的客户端。设备地址是局域网 IP，必须
            // 直连，不能被系统/应用 HTTP 代理劫持。
            client: Client::builder()
                .user_agent(DEFAULT_UA)
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .ok(),
        }
    }

    /// 搜索局域网内的 DLNA 媒体渲染器。
    pub async fn search_devices(&self) -> AppResult<Vec<DlnaDevice>> {
        let responders = ssdp_search().await?;
        let mut seen = std::collections::HashSet::new();
        let mut devices: Vec<DlnaDevice> = futures_util::stream::iter(responders)
            .map(|(location, usn)| async move {
                let resolved = self.resolve_device(&location).await.ok()?;
                Some(DlnaDevice {
                    usn,
                    name: resolved.name,
                    location,
                })
            })
            .buffer_unordered(6)
            .filter_map(|device| async { device })
            .collect()
            .await;
        devices.retain(|device| seen.insert(device.usn.clone()));
        devices.sort_by(|left, right| left.name.cmp(&right.name));
        Ok(devices)
    }

    /// 把 `url` 投到指定设备：启动中继、下发 SetAVTransportURI + Play。
    ///
    /// `headers` 是上游播放地址要求的请求头（UA/Referer 等），由中继代为
    /// 注入；电视端只访问本机中继。
    pub async fn cast(
        &self,
        location: String,
        url: String,
        headers: HashMap<String, String>,
        title: String,
        route: &ProxyRoute,
    ) -> AppResult<DlnaCastStatus> {
        let _control = self.control.lock().await;
        let client = self.device_client()?;
        let upstream = Url::parse(&url)
            .ok()
            .filter(allowed_media_url)
            .ok_or_else(|| dlna_error("直播流地址无效，无法投屏"))?;
        let device = self.resolve_device(&location).await?;
        let host = lan_ipv4(device.address)?;
        let relay = start_relay(host, device.address, upstream, headers, route)
            .await
            .map_err(dlna_error)?;
        self.stop_current().await;

        if let Err(error) = soap_action(
            client,
            &device.control_url,
            "SetAVTransportURI",
            &format!(
                "<InstanceID>0</InstanceID><CurrentURI>{}</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>",
                xml_escape(&relay.url)
            ),
        )
        .await
        {
            relay.close().await;
            return Err(error);
        }
        if let Err(error) = soap_action(
            client,
            &device.control_url,
            "Play",
            "<InstanceID>0</InstanceID><Speed>1</Speed>",
        )
        .await
        {
            relay.close().await;
            return Err(error);
        }

        let status = DlnaCastStatus {
            device_name: device.name.clone(),
            title,
        };
        let mut session = self
            .session
            .lock()
            .map_err(|_| dlna_error("投屏状态暂不可用"))?;
        *session = Some(CastSessionInner {
            device_name: status.device_name.clone(),
            title: status.title.clone(),
            control_url: device.control_url,
            relay,
        });
        Ok(status)
    }

    /// 停止当前投屏（AVTransport Stop 并关闭中继）。重复调用是安全的。
    pub async fn stop(&self) -> AppResult<()> {
        let _control = self.control.lock().await;
        self.stop_current().await;
        Ok(())
    }

    async fn stop_current(&self) {
        let inner = self.session.lock().ok().and_then(|mut guard| guard.take());
        let Some(inner) = inner else {
            return;
        };
        if let Some(client) = self.client.as_ref() {
            let _ = soap_action(
                client,
                &inner.control_url,
                "Stop",
                "<InstanceID>0</InstanceID>",
            )
            .await;
        }
        inner.relay.close().await;
    }

    pub fn status(&self) -> Option<DlnaCastStatus> {
        let session = self.session.lock().ok()?;
        let inner = session.as_ref()?;
        Some(DlnaCastStatus {
            device_name: inner.device_name.clone(),
            title: inner.title.clone(),
        })
    }

    /// 拉取并解析设备描述，定位 friendlyName 与 AVTransport controlURL。
    async fn resolve_device(&self, location: &str) -> AppResult<ResolvedDevice> {
        let (location, _) = device_url(location)?;
        let response = self
            .device_client()?
            .get(location.clone())
            .timeout(Duration::from_secs(3))
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| dlna_error("获取设备描述失败"))?;
        if !response.status().is_success() {
            return Err(dlna_error("获取设备描述失败"));
        }
        let xml = read_device_xml(response).await?;
        parse_device_description(&xml, location.as_str())
    }

    fn device_client(&self) -> AppResult<&Client> {
        self.client
            .as_ref()
            .ok_or_else(|| dlna_error("无法初始化投屏设备客户端"))
    }
}

async fn read_device_xml(mut response: reqwest::Response) -> AppResult<String> {
    const MAX_DEVICE_XML: usize = 256 * 1024;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| dlna_error("读取投屏设备响应失败"))?
    {
        if bytes.len() + chunk.len() > MAX_DEVICE_XML {
            return Err(dlna_error("投屏设备响应过大"));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// SSDP M-SEARCH，返回 `(LOCATION, USN)` 列表（按 LOCATION 去重）。
async fn ssdp_search() -> AppResult<Vec<(String, String)>> {
    let socket = UdpSocket::bind(("0.0.0.0", 0))
        .await
        .map_err(|error| dlna_error(format!("SSDP 端口绑定失败: {error}")))?;
    // 同时探测媒体渲染器与根设备：部分电视只应答 rootdevice，
    // 由后续的设备描述解析决定是否真的具备 AVTransport。
    for st in [
        "urn:schemas-upnp-org:device:MediaRenderer:1",
        "upnp:rootdevice",
        "ssdp:all",
    ] {
        let message = format!(
            "M-SEARCH * HTTP/1.1\r\nHOST: {SSDP_MULTICAST_ADDR}\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: {st}\r\n\r\n"
        );
        let _ = socket
            .send_to(message.as_bytes(), SSDP_MULTICAST_ADDR)
            .await;
    }

    let deadline = tokio::time::Instant::now() + SSDP_SEARCH_WINDOW;
    let mut buffer = vec![0_u8; 2048];
    let mut found: Vec<(String, String)> = Vec::new();
    while tokio::time::Instant::now() < deadline {
        let Ok(result) = tokio::time::timeout_at(deadline, socket.recv_from(&mut buffer)).await
        else {
            break;
        };
        let Ok((length, source)) = result else {
            break;
        };
        let text = String::from_utf8_lossy(&buffer[..length]);
        let Some(location) = header_value(&text, "LOCATION") else {
            continue;
        };
        if !device_url(&location).is_ok_and(|(_, addr)| source.ip() == IpAddr::V4(addr)) {
            continue;
        }
        let usn = header_value(&text, "USN").unwrap_or_else(|| location.clone());
        if !found.iter().any(|(existing, _)| existing == &location) {
            found.push((location, usn));
            if found.len() >= MAX_RESPONDERS {
                break;
            }
        }
    }
    Ok(found)
}

fn header_value(message: &str, header: &str) -> Option<String> {
    message.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.trim()
            .eq_ignore_ascii_case(header)
            .then(|| value.trim().to_string())
            .filter(|value| !value.is_empty())
    })
}

/// 从设备描述 XML 提取 friendlyName 与 AVTransport controlURL。
///
/// 输入是设备自报的受控 XML，这里用正则做有界提取即可，避免为单一
/// 用途引入完整的 XML 解析依赖。
fn parse_device_description(xml: &str, location: &str) -> AppResult<ResolvedDevice> {
    let (location, address) = device_url(location)?;
    let name = FRIENDLY_NAME_RE
        .captures(xml)
        .and_then(|captures| captures.get(1))
        .map(|matched| matched.as_str().trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "未知设备".into());

    let control_url = SERVICE_BLOCK_RE
        .captures_iter(xml)
        .find(|captures| captures[1].contains(AVTRANSPORT_TYPE))
        .and_then(|captures| {
            CONTROL_URL_RE
                .captures(&captures[1])
                .map(|inner| inner[1].to_string())
        })
        .ok_or_else(|| dlna_error("该设备不支持 AVTransport，无法投屏"))?;

    let control = location
        .join(&control_url)
        .map_err(|_| dlna_error("设备控制地址无效"))?;
    let (control, control_address) = device_url(control.as_str())?;
    if control_address != address {
        return Err(dlna_error("设备控制地址与发现地址不一致"));
    }
    Ok(ResolvedDevice {
        name,
        control_url: control.into(),
        address,
    })
}

fn device_url(raw: &str) -> AppResult<(Url, Ipv4Addr)> {
    let invalid = || dlna_error("仅支持局域网 IPv4 投屏设备");
    let url = Url::parse(raw).map_err(|_| invalid())?;
    let address = url
        .host_str()
        .and_then(|host| host.parse::<Ipv4Addr>().ok())
        .filter(|address| is_private_ipv4(*address) || address.is_link_local())
        .ok_or_else(invalid)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(invalid());
    }
    Ok((url, address))
}

fn xml_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

async fn soap_action(
    client: &reqwest::Client,
    control_url: &str,
    action: &str,
    arguments: &str,
) -> AppResult<()> {
    let body = format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\
<s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" \
s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body>\
<u:{action} xmlns:u=\"{AVTRANSPORT_TYPE}\">{arguments}</u:{action}>\
</s:Body></s:Envelope>"
    );
    let response = client
        .post(control_url)
        .timeout(Duration::from_secs(5))
        .header("SOAPACTION", format!("\"{AVTRANSPORT_TYPE}#{action}\""))
        .header("Content-Type", "text/xml; charset=\"utf-8\"")
        .body(body)
        .send()
        .await
        .map_err(|_| dlna_error("投屏指令发送失败，请确认电视与本机在同一局域网"))?;
    if !response.status().is_success() {
        return Err(dlna_error(format!(
            "设备拒绝投屏指令 {action}（HTTP {}）",
            response.status().as_u16()
        )));
    }
    let text = read_device_xml(response).await?;
    if text.contains("UPnPError") {
        return Err(dlna_error("设备返回 UPnP 错误，可能不支持该直播流格式"));
    }
    Ok(())
}

/// 本机的局域网 IPv4，用于拼接电视可访问的中继地址。
fn lan_ipv4(device: Ipv4Addr) -> AppResult<Ipv4Addr> {
    let local = StdUdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
        .and_then(|socket| {
            socket.connect((device, 9))?;
            socket.local_addr()
        })
        .map_err(|_| dlna_error("找不到前往投屏设备的网络接口"))?;
    match local.ip() {
        IpAddr::V4(address) if is_private_ipv4(address) || address.is_link_local() => Ok(address),
        _ => Err(dlna_error("未找到可用的局域网 IPv4 地址")),
    }
}

fn is_private_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    match octets {
        [192, 168, _, _] | [10, ..] => true,
        [172, second, ..] => (16..=31).contains(&second),
        _ => false,
    }
}

// ---------------------------------------------------------------------------
// 局域网中继代理
// ---------------------------------------------------------------------------

struct RelayHandle {
    url: String,
    task: JoinHandle<()>,
}

impl RelayHandle {
    async fn close(mut self) {
        self.task.abort();
        let _ = (&mut self.task).await;
    }
}

impl Drop for RelayHandle {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct RelayConfig {
    client: Client,
    upstream: Url,
    local_base: String,
    prefix: String,
    entry: &'static str,
    resources: hls::HlsResources,
}

async fn start_relay(
    host: Ipv4Addr,
    device: Ipv4Addr,
    upstream: Url,
    headers: HashMap<String, String>,
    route: &ProxyRoute,
) -> Result<RelayHandle, String> {
    // 设备控制仍直连；远端媒体回源与应用其他出站请求共用代理决策。
    // 长直播不设总超时，按连接/读空闲超时保护。每场投屏共享连接池。
    let mut upstream_headers = header::HeaderMap::new();
    for (name, value) in headers {
        upstream_headers.insert(
            header::HeaderName::try_from(name).map_err(|_| "投屏请求头无效")?,
            value.parse().map_err(|_| "投屏请求头无效")?,
        );
    }
    let client = http_client::with_route(
        Client::builder()
            .use_native_tls()
            .user_agent(DEFAULT_UA)
            .no_gzip()
            .no_brotli()
            .referer(false)
            .default_headers(upstream_headers)
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 10 || !allowed_media_url(attempt.url()) {
                    return attempt.stop();
                }
                attempt.follow()
            }))
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(45)),
        route,
    )
    .map_err(|error| error.message)?
    .build()
    .map_err(|_| "投屏网络客户端初始化失败".to_owned())?;
    let listener = TcpListener::bind((host, 0))
        .await
        .map_err(|error| format!("中继端口绑定失败: {error}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let entry = if hls::is_hls_manifest(&upstream, "") {
        "/index.m3u8"
    } else if upstream.path().to_ascii_lowercase().ends_with(".flv") {
        "/live.flv"
    } else {
        "/stream"
    };
    let prefix = format!("/{}", uuid::Uuid::new_v4().simple());
    let local_base = format!("http://{host}:{port}{prefix}");
    let url = format!("{local_base}{entry}");
    let config = Arc::new(RelayConfig {
        client,
        upstream,
        local_base,
        prefix,
        entry,
        resources: hls::HlsResources::new(),
    });
    let task = tokio::spawn(async move {
        let mut handlers = JoinSet::new();
        loop {
            tokio::select! {
                accepted = listener.accept(), if handlers.len() < 16 => {
                    let Ok((socket, peer)) = accepted else { break; };
                    if peer.ip() == IpAddr::V4(device) {
                        handlers.spawn(handle_relay_connection(socket, Arc::clone(&config)));
                    }
                }
                _ = handlers.join_next(), if !handlers.is_empty() => {}
            }
        }
    });
    Ok(RelayHandle { url, task })
}

/// 处理一条电视端连接：解析 GET 行 → 校验令牌 → 回源拉流 → 转发。
///
/// HLS 播放列表需要整体改写子地址；其余内容按字节流转发。
async fn handle_relay_connection(
    mut socket: TcpStream,
    config: Arc<RelayConfig>,
) -> Result<(), String> {
    let Ok(Ok(Some(buffer))) = tokio::time::timeout(
        Duration::from_secs(5),
        local_http::read_request_head(&mut socket, local_http::MAX_REQUEST_HEAD_BYTES),
    )
    .await
    else {
        return Ok(());
    };
    let request_head = String::from_utf8_lossy(&buffer);
    let (method, path) = local_http::request_line(&request_head);
    let path = path.split('?').next().unwrap_or_default();
    let Some(path) = path
        .strip_prefix(&config.prefix)
        .filter(|path| path.starts_with('/'))
    else {
        return local_http::write_simple_response(&mut socket, 403, "Forbidden", "").await;
    };
    let upstream = if path == config.entry {
        config.upstream.clone()
    } else if let Some(resource) = config
        .resources
        .resolve_path(path)
        .ok()
        .and_then(|resource| Url::parse(&resource).ok())
        .filter(allowed_media_url)
        .filter(|resource| {
            let origin = resource.origin().ascii_serialization();
            config.local_base.strip_suffix(&config.prefix) != Some(origin.as_str())
        })
    {
        resource
    } else {
        return local_http::write_simple_response(&mut socket, 404, "Not Found", "").await;
    };
    let mut request = match method {
        "HEAD" => config.client.head(upstream.clone()),
        "GET" => config.client.get(upstream.clone()),
        _ => {
            return local_http::write_simple_response(&mut socket, 405, "Method Not Allowed", "")
                .await;
        }
    };
    if let Some(range) = header_value(&request_head, "Range") {
        request = request.header(header::RANGE, range);
    }
    let mut response = match request.send().await {
        Ok(response) if response.status().is_success() => response,
        _ => return local_http::write_simple_response(&mut socket, 502, "Bad Gateway", "").await,
    };
    let status = response.status();
    let origin = response.url().clone();
    let content_type = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/octet-stream");
    let is_manifest = hls::is_hls_manifest(&origin, content_type)
        || hls::is_hls_manifest(&upstream, content_type);
    let reason = status.canonical_reason().unwrap_or("OK");
    if is_manifest && method == "GET" {
        let Ok(manifest) = hls::read_manifest(&mut response, Vec::new()).await else {
            return local_http::write_simple_response(&mut socket, 502, "Bad Gateway", "").await;
        };
        return hls::write_hls_manifest(
            &mut socket,
            status.as_u16(),
            reason,
            &manifest,
            &origin,
            &config.local_base,
            &config.resources,
        )
        .await;
    }
    let length = (!is_manifest)
        .then(|| response.headers().get(header::CONTENT_LENGTH))
        .flatten()
        .and_then(|value| value.to_str().ok());
    let range = response
        .headers()
        .get(header::CONTENT_RANGE)
        .and_then(|value| value.to_str().ok());
    let content_type = if is_manifest {
        "application/vnd.apple.mpegurl"
    } else {
        content_type
    };
    local_http::write_media_headers(
        &mut socket,
        status.as_u16(),
        reason,
        content_type,
        length,
        range,
        "no-store",
    )
    .await?;
    if method == "GET" {
        while let Some(chunk) = response.chunk().await.map_err(|_| "读取投屏媒体失败")? {
            socket
                .write_all(&chunk)
                .await
                .map_err(|_| "写入投屏媒体失败")?;
        }
    }
    Ok(())
}

fn allowed_media_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            let host = host.trim_end_matches('.').to_ascii_lowercase();
            host != "localhost"
                && !host.ends_with(".localhost")
                && !host
                    .trim_matches(['[', ']'])
                    .parse::<IpAddr>()
                    .is_ok_and(|address| {
                        let address = address.to_canonical();
                        address.is_unspecified() || address.is_loopback() || address.is_multicast()
                    })
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    #[test]
    fn device_description_extracts_avtransport_control_url() {
        let xml = r#"
<root>
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <device>
    <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
    <friendlyName>客厅电视</friendlyName>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
        <controlURL>/rc/control</controlURL>
      </service>
      <service>
        <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
        <controlURL>/avt/control</controlURL>
      </service>
    </serviceList>
  </device>
</root>"#;

        let resolved = parse_device_description(xml, "http://192.168.1.5:49152/desc.xml").unwrap();

        assert_eq!(resolved.name, "客厅电视");
        assert_eq!(resolved.control_url, "http://192.168.1.5:49152/avt/control");
    }

    #[tokio::test]
    async fn remote_media_relay_uses_the_application_proxy() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0; 4096];
            let n = socket.read(&mut request).await.unwrap();
            assert!(
                String::from_utf8_lossy(&request[..n])
                    .starts_with("GET http://stream.invalid/live.flv HTTP/1.1")
            );
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: video/x-flv\r\nContent-Length: 6\r\nConnection: close\r\n\r\nmedia!").await.unwrap();
        });
        let relay = start_relay(
            Ipv4Addr::LOCALHOST,
            Ipv4Addr::LOCALHOST,
            Url::parse("http://stream.invalid/live.flv").unwrap(),
            HashMap::new(),
            &ProxyRoute::Custom(proxy),
        )
        .await
        .unwrap();
        let response = http_client::direct_client()
            .get(&relay.url)
            .send()
            .await
            .unwrap();
        assert_eq!(response.bytes().await.unwrap().as_ref(), b"media!");
        server.await.unwrap();
        relay.close().await;
    }

    #[test]
    fn device_without_avtransport_is_rejected() {
        let xml = r#"<root><device><friendlyName>音箱</friendlyName></device></root>"#;

        let error =
            parse_device_description(xml, "http://192.168.1.6/desc.xml").expect_err("must reject");

        assert_eq!(error.code, "dlna_error");
    }

    #[test]
    fn private_ipv4_detection_covers_common_ranges() {
        assert!(is_private_ipv4(Ipv4Addr::new(192, 168, 1, 20)));
        assert!(is_private_ipv4(Ipv4Addr::new(10, 0, 0, 2)));
        assert!(is_private_ipv4(Ipv4Addr::new(172, 20, 0, 1)));
        // 172.16.0.0/12 到 172.31 为止。边界两侧都锁住，
        // 否则 `(16..=32)` 这类越界写法会把公网地址认成局域网。
        assert!(is_private_ipv4(Ipv4Addr::new(172, 31, 255, 254)));
        assert!(!is_private_ipv4(Ipv4Addr::new(172, 32, 0, 1)));
        assert!(!is_private_ipv4(Ipv4Addr::new(172, 15, 0, 1)));
        assert!(!is_private_ipv4(Ipv4Addr::new(172, 33, 0, 1)));
        assert!(!is_private_ipv4(Ipv4Addr::new(8, 8, 8, 8)));
    }

    #[test]
    fn hls_manifest_children_are_rewritten_through_the_relay() {
        let manifest = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n720p.m3u8\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\nhttps://cdn.example/live/seg-1.ts\n";
        let base = Url::parse("http://cdn.example/live/index.m3u8").unwrap();
        let resources = hls::HlsResources::new();
        let rewritten = hls::rewrite_hls_manifest(
            manifest,
            &base,
            "http://192.168.1.5:49152/session",
            &resources,
            None,
        );

        assert_eq!(
            rewritten
                .matches("http://192.168.1.5:49152/session/hls/")
                .count(),
            3
        );
        assert!(!rewritten.contains("cdn.example"));
        assert_eq!(
            resources.resolve(1).unwrap(),
            "http://cdn.example/live/720p.m3u8"
        );
        assert_eq!(
            resources.resolve(2).unwrap(),
            "http://cdn.example/live/key.bin"
        );
        assert_eq!(
            resources.resolve(3).unwrap(),
            "https://cdn.example/live/seg-1.ts"
        );
    }

    #[test]
    fn loopback_targets_are_denied() {
        for url in [
            "http://127.0.0.1:8080/x",
            "http://LOCALHOST/y",
            "https://[::ffff:127.0.0.1]/",
        ] {
            assert!(!allowed_media_url(&Url::parse(url).unwrap()));
        }
        assert!(allowed_media_url(
            &Url::parse("http://cdn.example/z").unwrap()
        ));
    }

    /// 端到端验证：模拟 DLNA 电视（设备描述 + SOAP 端点）与媒体源，
    /// 走完 cast 的完整链路——设备描述解析、SetAVTransportURI/Play 下发、
    /// 中继回源携带投屏 headers、令牌拦截与断开时的 Stop。
    #[tokio::test]
    async fn cast_end_to_end_against_a_mock_renderer() {
        let Some(host) = if_addrs::get_if_addrs()
            .unwrap()
            .into_iter()
            .find_map(|interface| match interface.ip() {
                IpAddr::V4(address) if is_private_ipv4(address) => Some(address),
                _ => None,
            })
        else {
            return;
        };

        let recorded: std::sync::Arc<std::sync::Mutex<Vec<String>>> =
            std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));

        // ---- 模拟渲染器：设备描述 + SOAP 控制端点 ----
        let renderer = TcpListener::bind((host, 0)).await.unwrap();
        let renderer_addr = renderer.local_addr().unwrap().to_string();
        let device_description = "<?xml version=\"1.0\"?>\
<root xmlns=\"urn:schemas-upnp-org:device-1-0\"><specVersion><major>1</major><minor>0</minor></specVersion>\
<device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>\
<friendlyName>客厅电视</friendlyName><serviceList><service>\
<serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>\
<controlURL>/control</controlURL></service></serviceList></device></root>";
        let recorded_renderer = Arc::clone(&recorded);
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = renderer.accept().await else {
                    break;
                };
                let recorded = Arc::clone(&recorded_renderer);
                tokio::spawn(async move {
                    let Some(request) = read_http_request(&mut socket).await else {
                        return;
                    };
                    let is_description = request.starts_with("GET /desc.xml");
                    recorded.lock().unwrap().push(request);
                    let body: Vec<u8> = if is_description {
                        device_description.as_bytes().to_vec()
                    } else {
                        // SOAP 成功应答；不能包含 "UPnPError"。
                        br#"{\"s:Envelope\":{}}"#.to_vec()
                    };
                    let content_type = if is_description {
                        "text/xml"
                    } else {
                        "text/xml; charset=\"utf-8\""
                    };
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        content_type,
                        body.len()
                    );
                    let _ = socket.write_all(head.as_bytes()).await;
                    let _ = socket.write_all(&body).await;
                    let _ = socket.flush().await;
                });
            }
        });

        // ---- 模拟媒体源：固定 FLV 字节，校验投屏 headers 注入 ----
        // 绑定到局域网地址而非回环：中继会拒绝回环上游，真实场景中媒体
        // 源也在本机之外。
        let origin = TcpListener::bind((host, 0)).await.unwrap();
        let origin_port = origin.local_addr().unwrap().port();
        let recorded_origin = Arc::clone(&recorded);
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = origin.accept().await else {
                    break;
                };
                let recorded = Arc::clone(&recorded_origin);
                tokio::spawn(async move {
                    let Some(request) = read_http_request(&mut socket).await else {
                        return;
                    };
                    recorded.lock().unwrap().push(request);
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: video/x-flv\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        b"FLV-BYTES-0123456789".len()
                    );
                    let _ = socket.write_all(head.as_bytes()).await;
                    let _ = socket.write_all(b"FLV-BYTES-0123456789").await;
                    let _ = socket.flush().await;
                });
            }
        });

        let manager = DlnaManager::new();
        let status = manager
            .cast(
                format!("http://{renderer_addr}/desc.xml"),
                format!("http://{host}:{origin_port}/live.flv"),
                [("referer".into(), "https://live.example/room".into())]
                    .into_iter()
                    .collect(),
                "测试直播".into(),
                &ProxyRoute::Direct,
            )
            .await
            .expect("cast should succeed against the mock renderer");
        assert_eq!(status.device_name, "客厅电视");

        // 设备描述被拉取，且两条 SOAP 指令都到达控制端点。
        let requests = recorded.lock().unwrap().clone();
        assert!(
            requests
                .iter()
                .any(|request| request.contains("GET /desc.xml"))
        );
        assert!(
            requests
                .iter()
                .any(|request| request.contains("#SetAVTransportURI"))
        );
        assert!(requests.iter().any(|request| request.contains("#Play")));

        // 从 SetAVTransportURI 提取下发给电视的中继地址并实际访问。
        let set_uri_request = requests
            .iter()
            .find(|request| request.contains("#SetAVTransportURI"))
            .expect("set uri request");
        let current_uri = {
            // 模式固定，用函数内 LazyLock 静态只编译一次。
            static CURRENT_URI_RE: LazyLock<Regex> =
                LazyLock::new(|| Regex::new(r"<CurrentURI>([^<]+)</CurrentURI>").unwrap());
            CURRENT_URI_RE
                .captures(set_uri_request)
                .map(|captures| captures[1].to_string())
                .expect("current uri in soap body")
                // SOAP 正文中的 XML 转义由接收方（电视）还原。
                .replace("&amp;", "&")
        };
        let current_uri = Url::parse(&current_uri).unwrap();
        assert_eq!(current_uri.host_str(), Some(host.to_string().as_str()));
        assert!(current_uri.path().ends_with("/live.flv"));
        assert!(current_uri.query().is_none());
        assert!(set_uri_request.contains("<CurrentURIMetaData>"));
        assert!(
            requests
                .iter()
                .any(|request| request.contains("<Speed>1</Speed>"))
        );

        // 经中继取流：内容来自媒体源，且上游请求带上了登记的 referer。
        // 测试客户端同样必须绕过系统代理，避免环境变量干扰断言。
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let response = client
            .get(current_uri.clone())
            .send()
            .await
            .expect("relay fetch");
        let status = response.status();
        let body = response.bytes().await.unwrap_or_default();
        assert_eq!(
            status,
            200,
            "relay said: {}",
            String::from_utf8_lossy(&body)
        );
        assert_eq!(body.as_ref(), b"FLV-BYTES-0123456789");
        let origin_requests = recorded.lock().unwrap().clone();
        assert!(origin_requests.iter().any(|request| {
            request.contains("GET /live.flv")
                && request.contains("referer: https://live.example/room")
        }));

        let tampered = current_uri.join("/wrong/live.flv").unwrap();
        let denied = client.get(tampered).send().await.expect("denied fetch");
        assert_eq!(denied.status(), 403);
        let unknown_resource = current_uri.join("hls/999.ts").unwrap();
        let denied = client
            .get(unknown_resource)
            .send()
            .await
            .expect("denied fetch");
        assert_eq!(denied.status(), 404);

        // 断开后电视收到 Stop。
        manager.stop().await.unwrap();
        let requests = recorded.lock().unwrap().clone();
        assert!(requests.iter().any(|request| request.contains("#Stop")));
        assert!(manager.status().is_none());
        assert!(
            TcpStream::connect((host, current_uri.port().unwrap()))
                .await
                .is_err()
        );
    }

    /// 读取一条完整 HTTP 请求（头 + Content-Length 正文）。
    async fn read_http_request(socket: &mut TcpStream) -> Option<String> {
        let mut buffer = Vec::with_capacity(1024);
        let mut byte = [0_u8; 1];
        loop {
            match socket.read(&mut byte).await {
                Ok(1) => buffer.push(byte[0]),
                _ => return None,
            }
            if buffer.ends_with(b"\r\n\r\n") || buffer.ends_with(b"\n\n") {
                break;
            }
            if buffer.len() > 16_384 {
                return None;
            }
        }
        let head_end = buffer
            .windows(4)
            .rposition(|window| window == b"\r\n\r\n")
            .map(|index| index + 4)
            .unwrap_or(buffer.len());
        let head = String::from_utf8_lossy(&buffer[..head_end]).to_string();
        let content_length = head
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.trim()
                    .eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().ok())?
            })
            .unwrap_or(0);
        let mut body = buffer[head_end.min(buffer.len())..].to_vec();
        while body.len() < content_length {
            match socket.read(&mut byte).await {
                Ok(1) => body.push(byte[0]),
                _ => break,
            }
        }
        Some(format!("{}{}", head, String::from_utf8_lossy(&body)))
    }
}
