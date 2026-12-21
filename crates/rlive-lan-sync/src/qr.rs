//! 扫码或手动配对的一次性局域网配置传输。
//!
//! 二维码含随机令牌和 AEAD 密钥；手动配对则从独立的 128 位随机码派生两者。配置正文
//! 留在发送设备，仅在短时会话中加密传输。接收端每次请求发送新挑战并绑定为附加认证
//! 数据，因而旧响应、篡改内容和过期会话都不能用于导入。

use std::io::{self, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use hkdf::Hkdf;
use sha2::Sha256;

const TICKET_PREFIX: &str = "rlnq1";
const REQUEST_MAGIC: &[u8; 8] = b"RLNQR001";
const RESPONSE_MAGIC: &[u8; 8] = b"RLNRT001";
const REQUEST_LEN: usize = 8 + TOKEN_LEN + CHALLENGE_LEN;
const RESPONSE_HEADER_LEN: usize = 8 + 4;
const MAX_ADDRESSES: usize = 6;
const TOKEN_LEN: usize = 16;
const KEY_LEN: usize = 32;
const CHALLENGE_LEN: usize = 16;
const NONCE_LEN: usize = 12;
const TAG_LEN: usize = 16;
const MAX_FAILED_TOKENS: u8 = 5;
/// 一次扫码或手动配对会话的有效期限。
pub const SESSION_LIFETIME: Duration = Duration::from_secs(120);
const MANUAL_CODE_LEN: usize = 16;
const MANUAL_CONTEXT: &[u8] = b"rlive-lan-manual-v1";
const MANUAL_TOKEN_INFO: &[u8] = b"token";
const MANUAL_KEY_INFO: &[u8] = b"key";
const QR_DECRYPT_ERROR: &str = "配置校验失败，二维码可能已失效或传输被篡改，请重新生成二维码";
const MANUAL_DECRYPT_ERROR: &str =
    "配置校验失败，配对码可能已失效或传输被篡改，请在发送端重新创建同步会话";
const QR_READ_ERROR: &str = "无法从桌面端读取配置，请重新生成二维码后重试";
const MANUAL_READ_ERROR: &str =
    "无法从发送设备读取配置，请核对同步地址和配对码，或重新创建同步会话";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(3);
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);
const CLIENT_TIMEOUT: Duration = Duration::from_secs(60);
const CONNECT_ATTEMPT_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_PAYLOAD_BYTES: usize = 17 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = NONCE_LEN + MAX_PAYLOAD_BYTES + TAG_LEN;

const STATUS_WAITING: u8 = 0;
const STATUS_SENDING: u8 = 1;
const STATUS_SENT: u8 = 2;
const STATUS_EXPIRED: u8 = 3;
const STATUS_FAILED: u8 = 4;

/// 发送端持有的一次性配置传输会话。
///
/// 丢弃会话会停止继续接受连接；配对码和正文不会出现在错误信息或日志中。
pub struct Session {
    ticket: String,
    stop: Arc<AtomicBool>,
    status: Arc<AtomicU8>,
}

impl Session {
    /// 返回嵌入二维码的短配对文本；手动配对会话返回空文本。
    pub fn ticket(&self) -> &str {
        &self.ticket
    }

    /// 返回传输状态：`waiting`、`sending`、`sent`、`expired` 或 `failed`。
    pub fn status(&self) -> &'static str {
        status_name(self.status.load(Ordering::Acquire))
    }

    /// 会话是否仍在等待首个接收请求。
    pub fn active(&self) -> bool {
        self.status.load(Ordering::Acquire) == STATUS_WAITING
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        finish(&self.status, STATUS_FAILED);
    }
}

struct Ticket {
    addresses: Vec<Ipv4Addr>,
    port: u16,
    token: [u8; TOKEN_LEN],
    key: [u8; KEY_LEN],
}

impl Ticket {
    fn encode(&self) -> String {
        let addresses = self
            .addresses
            .iter()
            .map(Ipv4Addr::to_string)
            .collect::<Vec<_>>()
            .join(",");
        format!(
            "{TICKET_PREFIX}:{addresses}:{}:{}:{}",
            self.port,
            URL_SAFE_NO_PAD.encode(self.token),
            URL_SAFE_NO_PAD.encode(self.key)
        )
    }

    fn parse(text: &str, allow_loopback: bool) -> Result<Self, String> {
        let invalid = || "不是有效的 rLiveN 配置二维码".to_owned();
        let text = text.trim();
        let mut parts = text.split(':');
        if parts.next() != Some(TICKET_PREFIX) {
            return Err(invalid());
        }
        let addresses_text = parts.next().ok_or_else(invalid)?;
        let port_text = parts.next().ok_or_else(invalid)?;
        let token_text = parts.next().ok_or_else(invalid)?;
        let key_text = parts.next().ok_or_else(invalid)?;
        if parts.next().is_some() {
            return Err(invalid());
        }

        let port = port_text.parse::<u16>().map_err(|_| invalid())?;
        if port == 0 || port.to_string() != port_text {
            return Err(invalid());
        }
        let mut addresses = Vec::new();
        for item in addresses_text.split(',') {
            if addresses.len() >= MAX_ADDRESSES {
                return Err(invalid());
            }
            let address = item.parse::<Ipv4Addr>().map_err(|_| invalid())?;
            if address.to_string() != item
                || !(is_lan_ipv4(address) || (allow_loopback && address.is_loopback()))
            {
                return Err("二维码中的地址不是局域网 IPv4 地址".to_owned());
            }
            if addresses.contains(&address) {
                return Err(invalid());
            }
            addresses.push(address);
        }
        if addresses.is_empty() {
            return Err(invalid());
        }
        let token = decode_fixed(token_text).ok_or_else(invalid)?;
        let key = decode_fixed(key_text).ok_or_else(invalid)?;
        Ok(Self {
            addresses,
            port,
            token,
            key,
        })
    }
}

/// 校验配对二维码文本，不连接网络。
///
/// 仅接受带端口的私有局域网 IPv4 地址、独立随机令牌和 256 位密钥。
pub fn validate(ticket: &str) -> Result<(), String> {
    Ticket::parse(ticket, false).map(|_| ())
}

/// 在私有局域网网卡上启动一次性配置传输。
///
/// 最多使用六个局域网地址和同一端口，优先选择 192.168 网段。会话最多等待 120 秒，
/// 只响应一次通过令牌验证的请求；接受请求后依次进入 `sending` 和 `sent` 或 `failed`。
pub fn start(payload: Vec<u8>) -> Result<Session, String> {
    let (listeners, addresses) = private_listeners()?;
    start_listeners(listeners, addresses, payload, false, SESSION_LIFETIME)
}

/// 在私有局域网网卡上启动手动配对的一次性配置传输。
///
/// 返回的配对码含 128 位随机材料，仅供本次会话使用。会话密钥和请求令牌用独立的
/// HKDF-SHA256 标签派生，配置正文仍通过挑战绑定的 AEAD 通道传输。会话与扫码会话
/// 一样在两分钟后过期，并只能成功传输一次。
pub(crate) fn start_manual(payload: Vec<u8>) -> Result<(Session, Vec<String>, String), String> {
    let (listeners, addresses) = private_listeners()?;
    start_manual_listeners(listeners, addresses, payload, false, SESSION_LIFETIME)
}

fn private_listeners() -> Result<(Vec<TcpListener>, Vec<Ipv4Addr>), String> {
    let candidates = super::private_ipv4_addresses()
        .map_err(|_| "未找到可用的局域网，请连接同一 Wi-Fi 或有线网络".to_owned())?
        .into_iter()
        .filter(|address| is_lan_ipv4(*address))
        .take(MAX_ADDRESSES)
        .collect::<Vec<_>>();
    bind_listeners(&candidates)
}

/// 从配对二维码读取桌面端配置正文。
///
/// 依次尝试二维码内的局域网地址，所有连接和读写共用同一总截止时间。正文以会话密钥
/// 解密，并绑定本次随机挑战；地址、令牌、密钥、密文或认证标签的改动都会使接收失败。
pub async fn receive(ticket: &str) -> Result<Vec<u8>, String> {
    let ticket = Ticket::parse(ticket, false)?;
    tokio::task::spawn_blocking(move || receive_ticket(&ticket))
        .await
        .map_err(|_| "读取配置失败，请重试".to_owned())?
}

/// 使用发送设备显示的局域网地址和手动配对码读取配置。
///
/// 地址只接受带端口的私有 IPv4 地址，不接受 URL 或公网地址。配对码区分大小写，
/// 必须与发送端显示的 22 位文本完全一致。
pub async fn receive_manual(address: &str, code: &str) -> Result<Vec<u8>, String> {
    receive_manual_with(address, code, false).await
}

async fn receive_manual_with(
    address: &str,
    code: &str,
    allow_loopback: bool,
) -> Result<Vec<u8>, String> {
    let ticket = manual_ticket(address, code, allow_loopback)?;
    tokio::task::spawn_blocking(move || {
        receive_ticket_with(&ticket, MANUAL_READ_ERROR, MANUAL_DECRYPT_ERROR)
    })
    .await
    .map_err(|_| "读取配置失败，请重试".to_owned())?
}

fn manual_ticket(address: &str, code: &str, allow_loopback: bool) -> Result<Ticket, String> {
    let invalid_address = || {
        "同步地址无效，请输入发送设备显示的局域网 IPv4 地址和端口，如 192.168.1.20:43210".to_owned()
    };
    let address = address.trim();
    let socket = address
        .parse::<SocketAddr>()
        .map_err(|_| invalid_address())?;
    let SocketAddr::V4(socket) = socket else {
        return Err(invalid_address());
    };
    if socket.port() == 0
        || socket.to_string() != address
        || !(is_lan_ipv4(*socket.ip()) || (allow_loopback && socket.ip().is_loopback()))
    {
        return Err(invalid_address());
    }
    let code = code.trim();
    let code_bytes = decode_fixed::<MANUAL_CODE_LEN>(code)
        .ok_or_else(|| "配对码无效，请输入发送设备显示的 22 位配对码".to_owned())?;
    let (token, key) = derive_manual_pairing(&code_bytes)?;
    Ok(Ticket {
        addresses: vec![*socket.ip()],
        port: socket.port(),
        token,
        key,
    })
}

fn derive_manual_pairing(
    code: &[u8; MANUAL_CODE_LEN],
) -> Result<([u8; TOKEN_LEN], [u8; KEY_LEN]), String> {
    let hkdf = Hkdf::<Sha256>::new(Some(MANUAL_CONTEXT), code);
    let mut token = [0u8; TOKEN_LEN];
    let mut key = [0u8; KEY_LEN];
    hkdf.expand(MANUAL_TOKEN_INFO, &mut token)
        .map_err(|_| "无法生成安全配对信息，请重试".to_owned())?;
    hkdf.expand(MANUAL_KEY_INFO, &mut key)
        .map_err(|_| "无法生成安全配对信息，请重试".to_owned())?;
    Ok((token, key))
}

fn bind_listeners(candidates: &[Ipv4Addr]) -> Result<(Vec<TcpListener>, Vec<Ipv4Addr>), String> {
    for (index, first_address) in candidates.iter().enumerate() {
        let Ok(first) = TcpListener::bind((*first_address, 0)) else {
            continue;
        };
        let port = first
            .local_addr()
            .map_err(|_| "无法读取配置传输地址".to_owned())?
            .port();
        let mut listeners = vec![first];
        let mut addresses = vec![*first_address];
        for address in candidates.iter().skip(index + 1) {
            if let Ok(listener) = TcpListener::bind((*address, port)) {
                listeners.push(listener);
                addresses.push(*address);
            }
        }
        return Ok((listeners, addresses));
    }
    Err("无法启动配置传输，请检查系统防火墙或网络权限".to_owned())
}

#[cfg(test)]
fn start_on_loopback(payload: Vec<u8>, lifetime: Duration) -> Result<Session, String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .map_err(|_| "测试无法启动本机传输服务".to_owned())?;
    start_listeners(
        vec![listener],
        vec![Ipv4Addr::LOCALHOST],
        payload,
        true,
        lifetime,
    )
}

#[cfg(test)]
fn start_manual_on_loopback(
    payload: Vec<u8>,
    lifetime: Duration,
) -> Result<(Session, Vec<String>, String), String> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .map_err(|_| "测试无法启动本机传输服务".to_owned())?;
    start_manual_listeners(
        vec![listener],
        vec![Ipv4Addr::LOCALHOST],
        payload,
        true,
        lifetime,
    )
}

fn start_manual_listeners(
    listeners: Vec<TcpListener>,
    addresses: Vec<Ipv4Addr>,
    payload: Vec<u8>,
    allow_loopback: bool,
    lifetime: Duration,
) -> Result<(Session, Vec<String>, String), String> {
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err("配置数据超过 17 MiB 局域网传输限制".to_owned());
    }
    let port = prepare_listeners(&listeners)?;
    let code_bytes = random_bytes::<MANUAL_CODE_LEN>()?;
    let code = URL_SAFE_NO_PAD.encode(code_bytes);
    let (token, key) = derive_manual_pairing(&code_bytes)?;
    let ticket = Ticket {
        addresses,
        port,
        token,
        key,
    };
    let addresses = ticket
        .addresses
        .iter()
        .map(|address| format!("{address}:{port}"))
        .collect();
    let session = start_transfer(
        listeners,
        ticket,
        payload,
        allow_loopback,
        lifetime,
        String::new(),
    )?;
    Ok((session, addresses, code))
}

fn start_listeners(
    listeners: Vec<TcpListener>,
    addresses: Vec<Ipv4Addr>,
    payload: Vec<u8>,
    allow_loopback: bool,
    lifetime: Duration,
) -> Result<Session, String> {
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err("配置数据超过 17 MiB 局域网传输限制".to_owned());
    }
    let port = prepare_listeners(&listeners)?;
    let token = random_bytes::<TOKEN_LEN>()?;
    let key = random_bytes::<KEY_LEN>()?;
    let ticket = Ticket {
        addresses,
        port,
        token,
        key,
    };
    let encoded = ticket.encode();
    start_transfer(
        listeners,
        ticket,
        payload,
        allow_loopback,
        lifetime,
        encoded,
    )
}

fn prepare_listeners(listeners: &[TcpListener]) -> Result<u16, String> {
    let port = listeners
        .first()
        .ok_or_else(|| "无法启动配置传输".to_owned())?
        .local_addr()
        .map_err(|_| "无法读取配置传输地址".to_owned())?
        .port();
    for listener in listeners {
        listener
            .set_nonblocking(true)
            .map_err(|_| "无法准备配置传输服务".to_owned())?;
    }
    Ok(port)
}

fn start_transfer(
    listeners: Vec<TcpListener>,
    ticket: Ticket,
    payload: Vec<u8>,
    allow_loopback: bool,
    lifetime: Duration,
    encoded: String,
) -> Result<Session, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let status = Arc::new(AtomicU8::new(STATUS_WAITING));
    let task_stop = Arc::clone(&stop);
    let task_status = Arc::clone(&status);
    thread::Builder::new()
        .name("rlive-qr-transfer".to_owned())
        .spawn(move || {
            run_session(
                listeners,
                &ticket,
                &payload,
                &task_stop,
                &task_status,
                allow_loopback,
                Instant::now() + lifetime,
            );
        })
        .map_err(|_| "无法启动配置传输线程".to_owned())?;
    Ok(Session {
        ticket: encoded,
        stop,
        status,
    })
}

fn run_session(
    listeners: Vec<TcpListener>,
    ticket: &Ticket,
    payload: &[u8],
    stop: &AtomicBool,
    status: &AtomicU8,
    allow_loopback: bool,
    deadline: Instant,
) {
    let mut failed_tokens = 0u8;
    let mut next_listener = 0usize;
    loop {
        if is_terminal(status.load(Ordering::Acquire)) {
            return;
        }
        if Instant::now() >= deadline {
            finish(status, STATUS_EXPIRED);
            return;
        }
        let mut accepted = None;
        for offset in 0..listeners.len() {
            let index = (next_listener + offset) % listeners.len();
            match listeners[index].accept() {
                Ok(value) => {
                    next_listener = (index + 1) % listeners.len();
                    accepted = Some(value);
                    break;
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {}
                Err(_) => {
                    finish(status, STATUS_FAILED);
                    return;
                }
            }
        }
        let Some((mut stream, peer)) = accepted else {
            thread::sleep(Duration::from_millis(10));
            continue;
        };
        let peer_allowed = match peer.ip() {
            IpAddr::V4(address) => is_lan_ipv4(address),
            IpAddr::V6(_) => false,
        } || (allow_loopback && peer.ip().is_loopback());
        if !peer_allowed || stream.set_nonblocking(false).is_err() {
            continue;
        }
        match handle_connection(&mut stream, ticket, payload, stop, status, deadline) {
            ConnectionResult::Terminal => return,
            ConnectionResult::RejectedToken => {
                failed_tokens = failed_tokens.saturating_add(1);
                if failed_tokens >= MAX_FAILED_TOKENS {
                    finish(status, STATUS_FAILED);
                    return;
                }
            }
            ConnectionResult::Ignored => {}
        }
    }
}

enum ConnectionResult {
    Terminal,
    RejectedToken,
    Ignored,
}

fn handle_connection(
    stream: &mut TcpStream,
    ticket: &Ticket,
    payload: &[u8],
    stop: &AtomicBool,
    status: &AtomicU8,
    deadline: Instant,
) -> ConnectionResult {
    let read_deadline = deadline.min(Instant::now() + REQUEST_TIMEOUT);
    let mut request = [0u8; REQUEST_LEN];
    if read_exact_until(stream, &mut request, read_deadline).is_err()
        || &request[..8] != REQUEST_MAGIC
    {
        return ConnectionResult::Ignored;
    }
    if !constant_time_eq(&request[8..8 + TOKEN_LEN], &ticket.token) {
        return ConnectionResult::RejectedToken;
    }
    if stop.load(Ordering::Acquire)
        || Instant::now() >= deadline
        || status
            .compare_exchange(
                STATUS_WAITING,
                STATUS_SENDING,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .is_err()
    {
        return ConnectionResult::Ignored;
    }
    let challenge: [u8; CHALLENGE_LEN] = request[8 + TOKEN_LEN..]
        .try_into()
        .expect("fixed request frame");
    let body = match encrypt_payload(&ticket.key, &ticket.token, &challenge, payload) {
        Ok(body) => body,
        Err(_) => {
            finish(status, STATUS_FAILED);
            return ConnectionResult::Terminal;
        }
    };
    let write_deadline = deadline.min(Instant::now() + WRITE_TIMEOUT);
    let result = write_response(stream, &body, stop, write_deadline);
    if stop.load(Ordering::Acquire) {
        finish(status, STATUS_FAILED);
    } else if result.is_ok() {
        finish(status, STATUS_SENT);
    } else if Instant::now() >= deadline {
        finish(status, STATUS_EXPIRED);
    } else {
        finish(status, STATUS_FAILED);
    }
    ConnectionResult::Terminal
}

fn read_exact_until(
    stream: &mut TcpStream,
    buffer: &mut [u8],
    deadline: Instant,
) -> io::Result<()> {
    let mut offset = 0;
    while offset < buffer.len() {
        let timeout = deadline.saturating_duration_since(Instant::now());
        if timeout.is_zero() {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "request read deadline exceeded",
            ));
        }
        stream.set_read_timeout(Some(timeout))?;
        match stream.read(&mut buffer[offset..]) {
            Ok(0) => {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "incomplete request frame",
                ));
            }
            Ok(read) => offset += read,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn write_response(
    stream: &mut TcpStream,
    body: &[u8],
    stop: &AtomicBool,
    deadline: Instant,
) -> io::Result<()> {
    let mut header = [0u8; RESPONSE_HEADER_LEN];
    header[..8].copy_from_slice(RESPONSE_MAGIC);
    header[8..].copy_from_slice(&(body.len() as u32).to_be_bytes());
    write_bounded(stream, &header, Some(stop), deadline)?;
    write_bounded(stream, body, Some(stop), deadline)?;
    stream.flush()
}

fn write_bounded(
    stream: &mut TcpStream,
    bytes: &[u8],
    stop: Option<&AtomicBool>,
    deadline: Instant,
) -> io::Result<()> {
    let mut offset = 0;
    while offset < bytes.len() {
        let timeout = deadline.saturating_duration_since(Instant::now());
        if stop.is_some_and(|stop| stop.load(Ordering::Acquire)) || timeout.is_zero() {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "transfer stopped or timed out",
            ));
        }
        stream.set_write_timeout(Some(timeout))?;
        match stream.write(&bytes[offset..]) {
            Ok(0) => {
                return Err(io::Error::new(
                    io::ErrorKind::WriteZero,
                    "response connection closed",
                ));
            }
            Ok(written) => offset += written,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn encode_request(token: &[u8; TOKEN_LEN], challenge: &[u8; CHALLENGE_LEN]) -> [u8; REQUEST_LEN] {
    let mut request = [0u8; REQUEST_LEN];
    request[..8].copy_from_slice(REQUEST_MAGIC);
    request[8..8 + TOKEN_LEN].copy_from_slice(token);
    request[8 + TOKEN_LEN..].copy_from_slice(challenge);
    request
}

fn receive_ticket(ticket: &Ticket) -> Result<Vec<u8>, String> {
    receive_ticket_with(ticket, QR_READ_ERROR, QR_DECRYPT_ERROR)
}

fn receive_ticket_with(
    ticket: &Ticket,
    read_error: &str,
    decrypt_error: &str,
) -> Result<Vec<u8>, String> {
    let challenge = random_bytes::<CHALLENGE_LEN>()?;
    let request = encode_request(&ticket.token, &challenge);
    let deadline = Instant::now() + CLIENT_TIMEOUT;
    let mut stream = None;
    for address in &ticket.addresses {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        let target = SocketAddr::new(IpAddr::V4(*address), ticket.port);
        if let Ok(connected) =
            TcpStream::connect_timeout(&target, remaining.min(CONNECT_ATTEMPT_TIMEOUT))
        {
            stream = Some(connected);
            break;
        }
    }
    let mut stream =
        stream.ok_or_else(|| "无法连接发送设备，请确认两台设备连接同一局域网后重试".to_owned())?;
    let failure = || read_error.to_owned();
    write_bounded(&mut stream, &request, None, deadline).map_err(|_| failure())?;
    let mut header = [0u8; RESPONSE_HEADER_LEN];
    read_exact_until(&mut stream, &mut header, deadline).map_err(|_| failure())?;
    if &header[..8] != RESPONSE_MAGIC {
        return Err(failure());
    }
    let length =
        u32::from_be_bytes(header[8..].try_into().expect("fixed response header")) as usize;
    if !(NONCE_LEN + TAG_LEN..=MAX_RESPONSE_BYTES).contains(&length) {
        return Err(failure());
    }
    let mut body = vec![0u8; length];
    read_exact_until(&mut stream, &mut body, deadline).map_err(|_| failure())?;
    decrypt_payload_with(&ticket.key, &ticket.token, &challenge, &body, decrypt_error)
}

fn associated_data(token: &[u8; TOKEN_LEN], challenge: &[u8; CHALLENGE_LEN]) -> Vec<u8> {
    let mut data = Vec::with_capacity(TICKET_PREFIX.len() + 1 + TOKEN_LEN + CHALLENGE_LEN);
    data.extend_from_slice(TICKET_PREFIX.as_bytes());
    data.push(0);
    data.extend_from_slice(token);
    data.extend_from_slice(challenge);
    data
}

fn encrypt_payload(
    key: &[u8; KEY_LEN],
    token: &[u8; TOKEN_LEN],
    challenge: &[u8; CHALLENGE_LEN],
    payload: &[u8],
) -> Result<Vec<u8>, String> {
    if payload.len() > MAX_PAYLOAD_BYTES {
        return Err("配置数据超过 17 MiB 加密传输限制".to_owned());
    }
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "无法准备配置加密".to_owned())?;
    let nonce_bytes = random_bytes::<NONCE_LEN>()?;
    let nonce = aes_gcm::Nonce::from(nonce_bytes);
    let aad = associated_data(token, challenge);
    let ciphertext = cipher
        .encrypt(
            &nonce,
            Payload {
                msg: payload,
                aad: &aad,
            },
        )
        .map_err(|_| "无法加密配置数据".to_owned())?;
    let mut body = Vec::with_capacity(NONCE_LEN + ciphertext.len());
    body.extend_from_slice(&nonce_bytes);
    body.extend_from_slice(&ciphertext);
    Ok(body)
}

#[cfg(test)]
fn decrypt_payload(
    key: &[u8; KEY_LEN],
    token: &[u8; TOKEN_LEN],
    challenge: &[u8; CHALLENGE_LEN],
    body: &[u8],
) -> Result<Vec<u8>, String> {
    decrypt_payload_with(key, token, challenge, body, QR_DECRYPT_ERROR)
}

fn decrypt_payload_with(
    key: &[u8; KEY_LEN],
    token: &[u8; TOKEN_LEN],
    challenge: &[u8; CHALLENGE_LEN],
    body: &[u8],
    decrypt_error: &str,
) -> Result<Vec<u8>, String> {
    if body.len() < NONCE_LEN + TAG_LEN || body.len() > MAX_RESPONSE_BYTES {
        return Err("桌面端返回的配置数据无效".to_owned());
    }
    let nonce_bytes: [u8; NONCE_LEN] = body[..NONCE_LEN]
        .try_into()
        .map_err(|_| "桌面端返回的配置数据无效".to_owned())?;
    let ciphertext = &body[NONCE_LEN..];
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "无法准备配置解密".to_owned())?;
    let nonce = aes_gcm::Nonce::from(nonce_bytes);
    let aad = associated_data(token, challenge);
    let plaintext = cipher
        .decrypt(
            &nonce,
            Payload {
                msg: ciphertext,
                aad: &aad,
            },
        )
        .map_err(|_| decrypt_error.to_owned())?;
    if plaintext.len() > MAX_PAYLOAD_BYTES {
        return Err("桌面端返回的配置数据超过大小限制".to_owned());
    }
    Ok(plaintext)
}

fn decode_fixed<const N: usize>(text: &str) -> Option<[u8; N]> {
    if text.is_empty() || text.contains('=') {
        return None;
    }
    let decoded = URL_SAFE_NO_PAD.decode(text).ok()?;
    let bytes: [u8; N] = decoded.try_into().ok()?;
    (URL_SAFE_NO_PAD.encode(bytes) == text).then_some(bytes)
}

fn random_bytes<const N: usize>() -> Result<[u8; N], String> {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).map_err(|_| "无法生成安全配对信息，请重试".to_owned())?;
    Ok(bytes)
}

fn is_lan_ipv4(address: Ipv4Addr) -> bool {
    address.is_private()
        || matches!(address.octets(), [100, second, ..] if (64..=127).contains(&second))
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    left.len() == right.len()
        && left
            .iter()
            .zip(right)
            .fold(0u8, |difference, (left, right)| difference | (left ^ right))
            == 0
}

fn status_name(status: u8) -> &'static str {
    match status {
        STATUS_WAITING => "waiting",
        STATUS_SENDING => "sending",
        STATUS_SENT => "sent",
        STATUS_EXPIRED => "expired",
        _ => "failed",
    }
}

fn is_terminal(status: u8) -> bool {
    matches!(status, STATUS_SENT | STATUS_EXPIRED | STATUS_FAILED)
}

fn finish(status: &AtomicU8, target: u8) {
    loop {
        let current = status.load(Ordering::Acquire);
        if is_terminal(current) {
            return;
        }
        if status
            .compare_exchange(current, target, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
        {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn private_ticket() -> Ticket {
        Ticket {
            addresses: vec![Ipv4Addr::new(192, 168, 1, 20), Ipv4Addr::new(10, 0, 0, 8)],
            port: 53123,
            token: [7; TOKEN_LEN],
            key: [9; KEY_LEN],
        }
    }

    #[test]
    fn validates_private_ticket_addresses_and_rejects_unsafe_formats() {
        let encoded = private_ticket().encode();
        validate(&encoded).unwrap();
        assert!(validate(&format!("{encoded}:extra")).is_err());

        for address in [
            Ipv4Addr::new(8, 8, 8, 8),
            Ipv4Addr::new(127, 0, 0, 1),
            Ipv4Addr::new(169, 254, 1, 1),
        ] {
            let mut ticket = private_ticket();
            ticket.addresses = vec![address];
            assert!(validate(&ticket.encode()).is_err());
        }
        let mut duplicate = private_ticket();
        duplicate.addresses = vec![Ipv4Addr::new(10, 0, 0, 8); 2];
        assert!(validate(&duplicate.encode()).is_err());
        let mut too_many = private_ticket();
        too_many.addresses = (1..=7)
            .map(|index| Ipv4Addr::new(10, 0, 0, index))
            .collect();
        assert!(validate(&too_many.encode()).is_err());

        let token = URL_SAFE_NO_PAD.encode([7; TOKEN_LEN]);
        let key = URL_SAFE_NO_PAD.encode([9; KEY_LEN]);
        assert!(validate(&format!("rlnq1:192.168.1.20:0:{token}:{key}")).is_err());
        assert!(validate(&format!("rlnq1:192.168.1.20:53123:{token}=:{key}")).is_err());
    }

    #[test]
    fn encrypts_and_authenticates_payload_with_the_request_challenge() {
        let ticket = private_ticket();
        let challenge = [3; CHALLENGE_LEN];
        let body = encrypt_payload(&ticket.key, &ticket.token, &challenge, b"profile").unwrap();
        assert!(!body.windows(7).any(|window| window == b"profile"));
        assert_eq!(
            decrypt_payload(&ticket.key, &ticket.token, &challenge, &body).unwrap(),
            b"profile"
        );
        assert!(decrypt_payload(&ticket.key, &ticket.token, &[4; CHALLENGE_LEN], &body).is_err());

        let mut tampered = body.clone();
        tampered[20] ^= 1;
        assert!(decrypt_payload(&ticket.key, &ticket.token, &challenge, &tampered).is_err());
        let mut wrong_key = ticket.key;
        wrong_key[0] ^= 1;
        assert!(decrypt_payload(&wrong_key, &ticket.token, &challenge, &body).is_err());
    }

    #[test]
    fn manual_pairing_derives_domain_separated_material() {
        let first = derive_manual_pairing(&[7; MANUAL_CODE_LEN]).unwrap();
        let same = derive_manual_pairing(&[7; MANUAL_CODE_LEN]).unwrap();
        let second = derive_manual_pairing(&[8; MANUAL_CODE_LEN]).unwrap();
        assert_eq!(first, same);
        assert_ne!(&first.0[..], &first.1[..TOKEN_LEN]);
        assert_ne!(first.0, second.0);
        assert_ne!(first.1, second.1);
    }

    #[test]
    fn manual_pairing_rejects_noncanonical_unsafe_inputs() {
        let code = URL_SAFE_NO_PAD.encode([5u8; MANUAL_CODE_LEN]);
        assert_eq!(code.len(), 22);
        assert!(!code.contains('='));

        let ticket = manual_ticket("192.168.1.20:53123", &format!(" {code} "), false).unwrap();
        assert_eq!(ticket.addresses, vec![Ipv4Addr::new(192, 168, 1, 20)]);
        assert_eq!(ticket.port, 53123);

        for address in [
            "",
            "http://192.168.1.20:53123",
            "192.168.1.20",
            "192.168.1.20:0",
            "192.168.1.20:053123",
            "127.0.0.1:53123",
            "8.8.8.8:53123",
            "[::1]:53123",
        ] {
            assert!(manual_ticket(address, &code, false).is_err(), "{address}");
        }
        for invalid in ["123456".to_owned(), format!("{code}="), "B".repeat(22)] {
            assert!(
                manual_ticket("192.168.1.20:53123", &invalid, false).is_err(),
                "{invalid}"
            );
        }
    }

    #[tokio::test]
    async fn transfers_payload_once_and_reports_completion() {
        let payload = vec![11u8; 4096];
        let session = start_on_loopback(payload.clone(), SESSION_LIFETIME).unwrap();
        assert_eq!(session.status(), "waiting");
        assert!(session.active());
        let ticket = Ticket::parse(session.ticket(), true).unwrap();
        assert_eq!(receive_ticket(&ticket).unwrap(), payload);
        assert_eq!(session.status(), "sent");
        assert!(!session.active());
        assert!(receive_ticket(&ticket).is_err());
    }

    #[tokio::test]
    async fn manual_transfer_authenticates_and_is_single_use() {
        let payload = vec![13u8; 4096];
        let (session, addresses, code) =
            start_manual_on_loopback(payload.clone(), SESSION_LIFETIME).unwrap();
        assert_eq!(session.ticket(), "");
        assert_eq!(session.status(), "waiting");
        assert_eq!(code.len(), 22);
        assert_eq!(addresses.len(), 1);
        assert!(addresses[0].starts_with("127.0.0.1:"));

        assert!(receive_manual(&addresses[0], &code).await.is_err());
        let mut wrong_code = code.clone();
        wrong_code.replace_range(..1, if code.starts_with('A') { "B" } else { "A" });
        assert!(
            receive_manual_with(&addresses[0], &wrong_code, true)
                .await
                .is_err()
        );
        assert_eq!(session.status(), "waiting");
        assert_eq!(
            receive_manual_with(&addresses[0], &code, true)
                .await
                .unwrap(),
            payload
        );
        assert_eq!(session.status(), "sent");
        assert!(
            receive_manual_with(&addresses[0], &code, true)
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn stopped_manual_transfer_cannot_be_reused() {
        let (session, addresses, code) =
            start_manual_on_loopback(vec![15u8; 1024], SESSION_LIFETIME).unwrap();
        let address = addresses[0].clone();
        drop(session);
        assert!(receive_manual_with(&address, &code, true).await.is_err());
    }

    #[tokio::test]
    async fn rejects_tampered_key_and_expired_sessions() {
        let session = start_on_loopback(vec![1, 2, 3], SESSION_LIFETIME).unwrap();
        let mut ticket = Ticket::parse(session.ticket(), true).unwrap();
        ticket.key[0] ^= 1;
        assert!(receive_ticket(&ticket).is_err());
        assert_eq!(session.status(), "sent");

        let expired = start_on_loopback(vec![1, 2, 3], Duration::from_millis(30)).unwrap();
        let ticket = Ticket::parse(expired.ticket(), true).unwrap();
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(expired.status(), "expired");
        assert!(!expired.active());
        assert!(receive_ticket(&ticket).is_err());
    }

    #[tokio::test]
    async fn stops_after_repeated_wrong_tokens() {
        let session = start_on_loopback(vec![1, 2, 3], SESSION_LIFETIME).unwrap();
        let mut wrong = Ticket::parse(session.ticket(), true).unwrap();
        wrong.token[0] ^= 1;
        for _ in 0..MAX_FAILED_TOKENS {
            assert!(receive_ticket(&wrong).is_err());
        }
        assert_eq!(session.status(), "failed");
        assert!(!session.active());
        let right = Ticket::parse(session.ticket(), true).unwrap();
        assert!(receive_ticket(&right).is_err());
    }

    #[test]
    fn enforces_the_transfer_size_limit() {
        assert!(start_on_loopback(vec![0; MAX_PAYLOAD_BYTES + 1], SESSION_LIFETIME).is_err());
        let ticket = private_ticket();
        assert!(
            encrypt_payload(
                &ticket.key,
                &ticket.token,
                &[0; CHALLENGE_LEN],
                &vec![0; MAX_PAYLOAD_BYTES + 1],
            )
            .is_err()
        );
    }
}
