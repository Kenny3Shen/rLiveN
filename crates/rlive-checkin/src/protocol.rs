use percent_encoding::percent_decode_str;
use reqwest::header::{ACCEPT, HeaderValue, ORIGIN, USER_AGENT};
use reqwest::{Client, RequestBuilder, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use rlive_live::http_client;
use rlive_live::sites::cookie::cookie_pairs;
use rlive_live::sites::douyu::UA;
use rlive_live::sites::json::json_i64_opt;
use rlive_settings::proxy::ProxyRoute;

use crate::{DouyuCheckinError, Result};

const SIGN_URL: &str = "https://apiv2.douyucdn.cn/h5nc/sign/sendSign";
const SIGN_ORIGIN: &str = "https://apiv2.douyucdn.cn";
const MAX_SIGN_REWARDS: usize = 128;
const UID_FIELDS: [&str; 7] = [
    "uid",
    "userId",
    "user_id",
    "receiverUid",
    "receiver_uid",
    "claimUid",
    "claim_uid",
];

/// 一次签到请求的可确认结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DailyCheckinOutcome {
    #[serde(rename = "checked")]
    Checked,
    #[serde(rename = "already")]
    AlreadyChecked,
}

struct CheckinCredentials {
    uid: String,
    token: HeaderValue,
}

impl CheckinCredentials {
    fn from_cookie(cookie: &str) -> Option<Self> {
        let pairs = cookie_pairs(cookie_header_value(cookie)?);
        let field = |name: &str| {
            let mut values = pairs.iter().filter(|(key, _)| key == name);
            let (_, raw) = values.next()?;
            if values.next().is_some() {
                return None;
            }
            let value = percent_decode_cookie_value(raw);
            (!value.is_empty() && value.bytes().all(|byte| byte.is_ascii_graphic()))
                .then_some(value)
        };

        let uid = field("acf_uid")?;
        let account_id = uid.parse::<std::num::NonZeroU64>().ok()?;
        if !uid.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        let mut token = HeaderValue::from_str(
            &[
                uid,
                field("acf_biz")?,
                field("acf_stk")?,
                field("acf_ct")?,
                field("acf_ltkid")?,
            ]
            .join("_"),
        )
        .ok()?;
        token.set_sensitive(true);
        Some(Self {
            uid: account_id.to_string(),
            token,
        })
    }
}

/// 从斗鱼 Cookie 中读取签到使用的账号 UID。
///
/// 五个网页会话字段必须完整、唯一且可组成合法请求头；否则返回 `None`。
pub fn daily_checkin_account_id(cookie: &str) -> Option<String> {
    Some(CheckinCredentials::from_cookie(cookie)?.uid)
}

/// 执行一次斗鱼每日签到。
///
/// 请求固定使用共享 HTTP 门面构建的禁重定向客户端，因此代理、TLS、超时和
/// 连接池策略与旧宿主一致，且任何重定向都不会重放签到凭据。
/// 自动系统代理在签到请求发出前连接失败时改走一次直连；自定义代理不回退。
pub async fn daily_checkin(cookie: &str, route: &ProxyRoute) -> Result<DailyCheckinOutcome> {
    daily_checkin_at(cookie, route, SIGN_URL).await
}

async fn daily_checkin_at(
    cookie: &str,
    route: &ProxyRoute,
    sign_url: &str,
) -> Result<DailyCheckinOutcome> {
    let credentials = CheckinCredentials::from_cookie(cookie).ok_or_else(auth_required)?;
    let build_request = |route| -> Result<RequestBuilder> {
        let client = http_client::build_no_redirect_client(route).map_err(|error| {
            DouyuCheckinError::with_retryable(error.code, error.message, error.retryable)
        })?;
        sign_request(&client, &credentials, sign_url)
    };
    let response = match build_request(route)?.send().await {
        Err(error) if should_retry_direct(route, sign_url, &error) => {
            tracing::warn!("斗鱼签到经系统代理连接失败，改为直连重试");
            build_request(&ProxyRoute::Direct)?.send().await
        }
        result => result,
    }
    .map_err(request_error)?;
    let status = response.status();
    if let Some(error) = response_status_error(status) {
        return Err(error);
    }
    let body = response.text().await.map_err(|_| unconfirmed())?;
    parse_response(&body, &credentials.uid)
}

fn cookie_header_value(value: &str) -> Option<&str> {
    const MAX_COOKIE_BYTES: usize = 16 * 1024;

    let value = value.trim();
    let value = value
        .get(..7)
        .filter(|prefix| prefix.eq_ignore_ascii_case("cookie:"))
        .map(|_| &value[7..])
        .unwrap_or(value)
        .trim();
    (!value.is_empty()
        && value.len() <= MAX_COOKIE_BYTES
        && value.is_ascii()
        && !value.bytes().any(|byte| byte.is_ascii_control()))
    .then_some(value)
}

fn percent_decode_cookie_value(value: &str) -> String {
    match percent_decode_str(value).decode_utf8() {
        Ok(decoded) => decoded.into_owned(),
        Err(_) => value.to_owned(),
    }
}

fn sign_request(
    client: &Client,
    credentials: &CheckinCredentials,
    sign_url: &str,
) -> Result<RequestBuilder> {
    let token = credentials.token.to_str().map_err(|_| auth_required())?;
    Ok(client
        .post(sign_url)
        .header(USER_AGENT, UA)
        .header(ACCEPT, "application/json")
        .header(ORIGIN, SIGN_ORIGIN)
        .form(&[("token", token)]))
}

fn should_retry_direct(route: &ProxyRoute, sign_url: &str, error: &reqwest::Error) -> bool {
    error.is_connect()
        && matches!(route, ProxyRoute::System(Some(_)))
        && Url::parse(sign_url).is_ok_and(|url| route.upstream_for_url(&url).is_some())
}

fn request_error(error: reqwest::Error) -> DouyuCheckinError {
    if error.is_connect() {
        network_error()
    } else {
        unconfirmed()
    }
}

fn response_status_error(status: StatusCode) -> Option<DouyuCheckinError> {
    if status.is_success() {
        None
    } else if status == StatusCode::UNAUTHORIZED {
        Some(auth_required())
    } else if status == StatusCode::TOO_MANY_REQUESTS {
        Some(rate_limited())
    } else if status.is_server_error()
        || status.is_redirection()
        || status == StatusCode::REQUEST_TIMEOUT
    {
        Some(unconfirmed())
    } else {
        Some(rejected_http(status))
    }
}

fn parse_response(body: &str, expected_uid: &str) -> Result<DailyCheckinOutcome> {
    let value: Value = serde_json::from_str(body).map_err(|_| {
        if body.contains("<div class=\"txt\">登录信息获取失败</div>") {
            auth_required()
        } else {
            unconfirmed()
        }
    })?;
    let response = value.as_object().ok_or_else(unconfirmed)?;
    validate_uid_fields(response, expected_uid)?;
    let data_value = response.get("data");
    let data_object = data_value.and_then(Value::as_object);
    if let Some(data) = data_object {
        validate_uid_fields(data, expected_uid)?;
    }

    if response_has_message(response, is_auth_message)
        || data_object.is_some_and(|data| response_has_message(data, is_auth_message))
    {
        return Err(auth_required());
    }
    if response_has_message(response, is_verification_message)
        || data_object.is_some_and(|data| response_has_message(data, is_verification_message))
    {
        return Err(verification_required());
    }
    if response_has_message(response, is_rate_limit_message)
        || data_object.is_some_and(|data| response_has_message(data, is_rate_limit_message))
    {
        return Err(rate_limited());
    }
    let response_error = response.get("error").map(json_i64_opt);
    let already_checked = response_has_message(response, is_already_checked_message)
        || data_object.is_some_and(|data| response_has_message(data, is_already_checked_message));
    if already_checked {
        let has_structured_data = matches!(data_value, Some(Value::Array(_) | Value::Object(_)));
        return if matches!(response_error, Some(Some(_))) && has_structured_data {
            Ok(DailyCheckinOutcome::AlreadyChecked)
        } else {
            Err(unconfirmed())
        };
    }
    match response_error {
        Some(Some(0)) => {}
        Some(Some(code)) => return Err(rejected_business(code)),
        _ => return Err(unconfirmed()),
    }
    validate_optional_zero_fields(response, &["code", "result"])?;

    let data = data_value.ok_or_else(unconfirmed)?;
    if let Some(entries) = data.as_array() {
        return if entries.is_empty() {
            Ok(DailyCheckinOutcome::AlreadyChecked)
        } else {
            Err(unconfirmed())
        };
    }

    let data = data.as_object().ok_or_else(unconfirmed)?;
    validate_optional_zero_fields(data, &["code", "result", "error"])?;
    let rewards = data
        .get("sign_pl")
        .and_then(Value::as_array)
        .ok_or_else(unconfirmed)?;
    if rewards.len() > MAX_SIGN_REWARDS {
        return Err(unconfirmed());
    }
    for reward in rewards {
        let reward = reward.as_object().ok_or_else(unconfirmed)?;
        reward
            .get("name")
            .and_then(Value::as_str)
            .ok_or_else(unconfirmed)?;
        reward
            .get("cnt")
            .and_then(json_i64_opt)
            .filter(|count| *count >= 0)
            .ok_or_else(unconfirmed)?;
    }
    Ok(DailyCheckinOutcome::Checked)
}

fn is_auth_message(message: &str) -> bool {
    [
        "登录信息获取失败",
        "请先登录",
        "登录已过期",
        "token已过期",
        "用户未登录",
        "用户未登陆",
    ]
    .iter()
    .any(|reason| message.contains(reason))
}

fn is_verification_message(message: &str) -> bool {
    [
        "请完成验证",
        "请进行验证",
        "安全验证",
        "验证码",
        "需要验证",
        "行为可能存在风险",
        "账号存在风险",
        "触发风控",
    ]
    .iter()
    .any(|reason| message.contains(reason))
}

fn is_rate_limit_message(message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    [
        "请求过于频繁",
        "操作过于频繁",
        "请求太频繁",
        "操作太频繁",
        "too many requests",
        "rate limit",
        "rate limited",
    ]
    .iter()
    .any(|reason| message.contains(reason))
}

fn is_already_checked_message(message: &str) -> bool {
    let message = message
        .trim()
        .trim_end_matches(['。', '.', '！', '!'])
        .trim()
        .to_ascii_lowercase();
    matches!(
        message.as_str(),
        "已签到"
            | "今日已签到"
            | "今天已签到"
            | "今日已经签到"
            | "今天已经签到"
            | "您今日已签到"
            | "您今天已签到"
            | "您今日已经签到"
            | "您今天已经签到"
            | "重复签到"
            | "请勿重复签到"
            | "已签到，请勿重复签到"
            | "今日已签到，请勿重复签到"
            | "今日已签到，无需重复签到"
            | "already checked in"
            | "already signed in"
            | "already checked in today"
            | "already signed in today"
    )
}

fn response_has_message(response: &Map<String, Value>, predicate: impl Fn(&str) -> bool) -> bool {
    ["msg", "message"].iter().any(|field| {
        response
            .get(*field)
            .and_then(Value::as_str)
            .is_some_and(&predicate)
    })
}

fn validate_optional_zero_fields(object: &Map<String, Value>, fields: &[&str]) -> Result<()> {
    for field in fields {
        if let Some(value) = object.get(*field) {
            match json_i64_opt(value) {
                Some(0) => {}
                Some(code) => return Err(rejected_business(code)),
                None => return Err(unconfirmed()),
            }
        }
    }
    Ok(())
}

fn validate_uid_fields(object: &Map<String, Value>, expected_uid: &str) -> Result<()> {
    for field in UID_FIELDS {
        if let Some(value) = object.get(field)
            && !uid_matches(value, expected_uid)
        {
            return Err(unconfirmed());
        }
    }
    Ok(())
}

fn uid_matches(value: &Value, expected_uid: &str) -> bool {
    let Ok(expected_uid) = expected_uid.parse::<u64>() else {
        return false;
    };
    match value {
        Value::Number(number) => number.as_u64() == Some(expected_uid),
        Value::String(value) => value.trim().parse::<u64>().ok() == Some(expected_uid),
        _ => false,
    }
}

fn auth_required() -> DouyuCheckinError {
    DouyuCheckinError::new("douyu_checkin_auth_required", "斗鱼签到需要重新登录")
}

fn network_error() -> DouyuCheckinError {
    DouyuCheckinError::new(
        "douyu_checkin_network",
        "无法连接斗鱼签到服务，请检查网络或代理设置",
    )
    .retryable()
}

fn rate_limited() -> DouyuCheckinError {
    DouyuCheckinError::new(
        "douyu_checkin_rate_limited",
        "斗鱼限制了签到请求频率，请稍后再试",
    )
    .retryable()
}

fn verification_required() -> DouyuCheckinError {
    DouyuCheckinError::new(
        "douyu_checkin_verification_required",
        "斗鱼要求完成安全验证，请在斗鱼客户端处理后再重新登录 rLive",
    )
}

fn unconfirmed() -> DouyuCheckinError {
    DouyuCheckinError::new(
        "douyu_checkin_unconfirmed",
        "斗鱼签到回执异常，无法确认是否成功",
    )
}

const REJECTED_MESSAGE: &str = "斗鱼未接受本次签到请求";

fn rejected_business(code: i64) -> DouyuCheckinError {
    DouyuCheckinError::new(
        "douyu_checkin_rejected",
        format!("{REJECTED_MESSAGE}（业务码 {code}）"),
    )
}

fn rejected_http(status: StatusCode) -> DouyuCheckinError {
    DouyuCheckinError::new(
        "douyu_checkin_rejected",
        format!("{REJECTED_MESSAGE}（HTTP {}）", status.as_u16()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use rlive_settings::proxy::SystemProxy;
    use serde_json::json;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpSocket};
    use tokio::time::timeout;

    const TEST_COOKIE: &str =
        "acf_uid=42; acf_ltkid=ticket; acf_stk=a%2Bb%3D; acf_ct=0; acf_biz=1; other=value";

    fn system_proxy(address: String) -> ProxyRoute {
        ProxyRoute::System(Some(SystemProxy {
            http: Some(address.clone()),
            https: Some(address),
            bypass: Vec::new(),
        }))
    }

    #[test]
    fn checkin_token_uses_the_five_web_session_fields() {
        let cookie = "Cookie: acf_uid=42; acf_ltkid=ticket; acf_stk=a%2Bb%3D; acf_ct=0; acf_biz=1; other=value";
        let credentials = CheckinCredentials::from_cookie(cookie).unwrap();
        assert_eq!(daily_checkin_account_id(cookie).as_deref(), Some("42"));
        assert_eq!(credentials.token.to_str().unwrap(), "42_1_a+b=_0_ticket");
        assert!(credentials.token.is_sensitive());

        for invalid in [
            "acf_username=42; acf_stk=stub; acf_ltkid=stub",
            "acf_uid=0; acf_biz=1; acf_stk=stub; acf_ct=0; acf_ltkid=stub",
            "acf_uid=42; acf_biz=1; acf_stk=%0A; acf_ct=0; acf_ltkid=stub",
            "acf_uid=42; acf_uid=43; acf_biz=1; acf_stk=stub; acf_ct=0; acf_ltkid=stub",
        ] {
            assert_eq!(daily_checkin_account_id(invalid), None);
        }
    }

    #[test]
    fn checkin_sends_only_the_form_encoded_token_and_url_origin() {
        let credentials = CheckinCredentials::from_cookie(TEST_COOKIE).unwrap();
        let client = http_client::build_no_redirect_client(&ProxyRoute::Direct).unwrap();
        let request = sign_request(&client, &credentials, SIGN_URL)
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(request.method(), reqwest::Method::POST);
        assert_eq!(request.url().as_str(), SIGN_URL);
        assert!(!request.headers().contains_key("cookie"));
        assert!(!request.headers().contains_key("aid"));
        assert!(!request.headers().contains_key("token"));
        assert_eq!(request.headers()[ORIGIN], SIGN_ORIGIN);
        assert!(
            request.headers()["content-type"]
                .to_str()
                .unwrap()
                .starts_with("application/x-www-form-urlencoded")
        );
        assert_eq!(
            request.body().and_then(reqwest::Body::as_bytes).unwrap(),
            b"token=42_1_a%2Bb%3D_0_ticket"
        );
    }

    #[tokio::test]
    async fn only_system_proxy_connection_failure_retries_direct() {
        let proxy = TcpSocket::new_v4().unwrap();
        proxy.bind("127.0.0.1:0".parse().unwrap()).unwrap();
        let address = format!("http://{}", proxy.local_addr().unwrap());
        let direct = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/sign", direct.local_addr().unwrap());
        let custom = ProxyRoute::Custom(address.clone());
        let system = system_proxy(address);
        let server = async {
            let (mut stream, _) = direct.accept().await.unwrap();
            read_post(&mut stream).await;
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"error\":0,\"data\":[]}")
                .await
                .unwrap();
        };
        timeout(Duration::from_secs(3), async {
            let error = daily_checkin_at(TEST_COOKIE, &custom, &url)
                .await
                .unwrap_err();
            assert_eq!(error.code, "douyu_checkin_network");
            let (result, ()) = tokio::join!(daily_checkin_at(TEST_COOKIE, &system, &url), server);
            assert_eq!(result.unwrap(), DailyCheckinOutcome::AlreadyChecked);
        })
        .await
        .unwrap();
    }

    async fn read_post(stream: &mut tokio::net::TcpStream) {
        let mut request = Vec::new();
        while !request.ends_with(b"token=42_1_a%2Bb%3D_0_ticket") {
            request.push(stream.read_u8().await.unwrap());
        }
        assert!(request.starts_with(b"POST "));
    }

    #[tokio::test]
    async fn interrupted_tls_tunnel_requires_an_active_system_proxy_to_retry() {
        let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", proxy.local_addr().unwrap());
        let system = system_proxy(address.clone());
        let tunnel = async {
            let (mut stream, _) = proxy.accept().await.unwrap();
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(stream.read_u8().await.unwrap());
            }
            assert!(request.starts_with(b"CONNECT apiv2.douyucdn.cn:443 HTTP/1.1\r\n"));
            stream
                .write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                .await
                .unwrap();
            assert_eq!(stream.read_u8().await.unwrap(), 22);
        };
        let client = http_client::build_no_redirect_client(&system).unwrap();
        let (result, ()) = timeout(Duration::from_secs(3), async {
            tokio::join!(client.get(SIGN_URL).send(), tunnel)
        })
        .await
        .unwrap();
        let error = result.unwrap_err();
        assert!(should_retry_direct(&system, SIGN_URL, &error));
        let bypass = ProxyRoute::System(Some(SystemProxy {
            https: Some(address.clone()),
            bypass: vec!["apiv2.douyucdn.cn".into()],
            ..Default::default()
        }));
        let http_only = ProxyRoute::System(Some(SystemProxy {
            http: Some(address.clone()),
            ..Default::default()
        }));
        for route in [
            bypass,
            http_only,
            ProxyRoute::Custom(address),
            ProxyRoute::Direct,
        ] {
            assert!(!should_retry_direct(&route, SIGN_URL, &error));
        }
    }

    #[tokio::test]
    async fn sent_request_disconnect_does_not_bypass_system_proxy() {
        let direct = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/sign", direct.local_addr().unwrap());
        let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let route = system_proxy(format!("http://{}", proxy.local_addr().unwrap()));
        let disconnect = async {
            let (mut stream, _) = proxy.accept().await.unwrap();
            read_post(&mut stream).await;
        };
        let (result, ()) = timeout(Duration::from_secs(3), async {
            tokio::join!(daily_checkin_at(TEST_COOKIE, &route, &url), disconnect)
        })
        .await
        .unwrap();
        assert_eq!(result.unwrap_err().code, "douyu_checkin_unconfirmed");
        assert_eq!(
            direct.into_std().unwrap().accept().unwrap_err().kind(),
            std::io::ErrorKind::WouldBlock
        );
    }

    #[test]
    fn checkin_accepts_only_confirmed_success_shapes() {
        let rewards = (0..MAX_SIGN_REWARDS)
            .map(|index| json!({"name": format!("奖励{index}"), "cnt": index.to_string()}))
            .collect::<Vec<_>>();
        for (body, expected) in [
            (
                json!({"error": 0, "data": []}),
                DailyCheckinOutcome::AlreadyChecked,
            ),
            (
                json!({"error": "0", "data": {"sign_pl": []}}),
                DailyCheckinOutcome::Checked,
            ),
            (
                json!({
                    "error": 0,
                    "code": 0,
                    "result": "0",
                    "uid": 42,
                    "data": {
                        "sign_pl": [
                            {"name": "鱼丸", "cnt": 10},
                            {
                                "name": "礼物",
                                "cnt": "0",
                                "receiverUid": "999",
                                "code": 99
                            }
                        ],
                        "error": 0,
                        "userId": 42
                    }
                }),
                DailyCheckinOutcome::Checked,
            ),
            (
                json!({"error": 0, "data": {"sign_pl": rewards}}),
                DailyCheckinOutcome::Checked,
            ),
        ] {
            assert_eq!(
                parse_response(&body.to_string(), "42").unwrap(),
                expected,
                "{body}"
            );
        }
    }

    #[test]
    fn checkin_rejects_explicit_failure_codes() {
        for (body, code) in [
            (r#"{"error":1,"data":[]}"#, "业务码 1"),
            (r#"{"error":-1,"data":[]}"#, "业务码 -1"),
            (r#"{"error":901,"data":[]}"#, "业务码 901"),
            (r#"{"error":3004,"data":[]}"#, "业务码 3004"),
            (r#"{"error":0,"code":1,"data":{"sign_pl":[]}}"#, "业务码 1"),
            (
                r#"{"error":0,"result":"2","data":{"sign_pl":[]}}"#,
                "业务码 2",
            ),
            (
                r#"{"error":0,"data":{"sign_pl":[],"error":-1}}"#,
                "业务码 -1",
            ),
        ] {
            let error = parse_response(body, "42").unwrap_err();
            assert_eq!(error.code, "douyu_checkin_rejected", "{body}");
            assert!(error.message.contains(code), "{body}: {}", error.message);
        }
    }

    #[test]
    fn checkin_classifies_only_explicit_service_messages() {
        for body in [
            r#"{"error":8,"msg":"请完成验证","data":{}}"#,
            r#"{"error":0,"msg":"请完成验证","data":{"sign_pl":[]}}"#,
            r#"{"error":0,"message":"您的行为可能存在风险，请完成验证","data":[]}"#,
            r#"{"error":0,"data":{"sign_pl":[],"message":"请完成验证"}}"#,
        ] {
            let error = parse_response(body, "42").unwrap_err();
            assert_eq!(error.code, "douyu_checkin_verification_required", "{body}");
            assert!(error.message.contains("安全验证"), "{body}");
        }

        for body in [
            r#"{"error":1,"msg":"今日已签到。","data":[]}"#,
            r#"{"error":0,"data":{"message":"重复签到"}}"#,
        ] {
            assert_eq!(
                parse_response(body, "42").unwrap(),
                DailyCheckinOutcome::AlreadyChecked,
                "{body}"
            );
        }

        let rate_limited = parse_response(r#"{"error":0,"msg":"操作过于频繁"}"#, "42").unwrap_err();
        assert_eq!(rate_limited.code, "douyu_checkin_rate_limited");
        assert!(rate_limited.retryable);
    }

    #[test]
    fn already_checked_requires_an_explicit_short_status() {
        for message in [
            "今日已签到",
            "您今天已经签到。",
            "请勿重复签到！",
            "Already signed in today.",
        ] {
            assert!(is_already_checked_message(message), "{message}");
        }
        for message in [
            "无法确认是否已签到",
            "签到失败，今日尚未签到",
            "请联系客服确认是否已经签到",
            "已签到状态读取失败",
            "not already signed in",
        ] {
            assert!(!is_already_checked_message(message), "{message}");
        }

        for body in [
            r#"{"error":1,"msg":"无法确认是否已签到","data":[]}"#,
            r#"{"error":1,"msg":"签到失败，今日尚未签到","data":[]}"#,
        ] {
            let error = parse_response(body, "42").unwrap_err();
            assert_eq!(error.code, "douyu_checkin_rejected", "{body}");
            assert!(error.message.contains("业务码 1"), "{body}");
        }

        for body in [
            r#"{"msg":"今日已签到","data":[]}"#,
            r#"{"error":"x","msg":"今日已签到","data":[]}"#,
            r#"{"error":0,"msg":"今日已签到","data":null}"#,
            r#"{"error":0,"msg":"今日已签到"}"#,
        ] {
            assert_eq!(
                parse_response(body, "42").unwrap_err().code,
                "douyu_checkin_unconfirmed",
                "{body}"
            );
        }
    }

    #[test]
    fn checkin_does_not_confirm_unknown_or_inconsistent_receipts() {
        for body in [
            r#"{"data":{"sign_pl":[]}}"#,
            r#"{"error":"x","data":{"sign_pl":[]}}"#,
            r#"{"error":0,"code":"x","data":{"sign_pl":[]}}"#,
            r#"{"error":0,"data":{}}"#,
            r#"{"error":0,"data":null}"#,
            r#"{"error":0,"data":[1]}"#,
            r#"{"error":0,"data":{"sign_pl":null}}"#,
            r#"{"error":0,"data":{"sign_pl":{}}}"#,
            r#"{"error":0,"data":{"sign_pl":[{"name":1,"cnt":1}]}}"#,
            r#"{"error":0,"data":{"sign_pl":[{"name":"鱼丸"}]}}"#,
            r#"{"error":0,"data":{"sign_pl":[{"name":"鱼丸","cnt":-1}]}}"#,
            r#"{"error":0,"data":{"sign_pl":[{"name":"鱼丸","cnt":"1.5"}]}}"#,
            r#"{"error":0,"uid":43,"data":{"sign_pl":[]}}"#,
            r#"{"error":0,"data":{"sign_pl":[],"claimUid":"43"}}"#,
            r#"{"error":0,"uid":43,"msg":"请先登录","data":{"sign_pl":[]}}"#,
            r#"{"error":0,"msg":"请先登录","data":{"sign_pl":[],"userId":43}}"#,
            "<html>请完成验证后重试</html>",
            "<html>Server error</html>",
        ] {
            assert_eq!(
                parse_response(body, "42").unwrap_err().code,
                "douyu_checkin_unconfirmed"
            );
        }

        let too_many = json!({
            "error": 0,
            "data": {
                "sign_pl": (0..=MAX_SIGN_REWARDS)
                    .map(|index| json!({"name": "鱼丸", "cnt": index}))
                    .collect::<Vec<_>>()
            }
        });
        assert_eq!(
            parse_response(&too_many.to_string(), "42")
                .unwrap_err()
                .code,
            "douyu_checkin_unconfirmed"
        );
    }

    #[test]
    fn checkin_keeps_explicit_login_failure_recognition() {
        for body in [
            r#"{"error":1,"msg":"请先登录","data":[]}"#,
            r#"{"error":-1,"msg":"用户未登陆或token已过期"}"#,
            r#"{"error":1,"message":"登录已过期","data":[]}"#,
            r#"{"error":0,"data":{"sign_pl":[],"message":"请先登录"}}"#,
            r#"<html><div class="txt">登录信息获取失败</div></html>"#,
        ] {
            assert_eq!(
                parse_response(body, "42").unwrap_err().code,
                "douyu_checkin_auth_required"
            );
        }
    }

    #[test]
    fn only_rate_limits_and_connect_failures_are_retryable() {
        let rate_limited = response_status_error(StatusCode::TOO_MANY_REQUESTS).unwrap();
        assert_eq!(rate_limited.code, "douyu_checkin_rate_limited");
        assert!(rate_limited.retryable);

        let server_error = response_status_error(StatusCode::BAD_GATEWAY).unwrap();
        assert_eq!(server_error.code, "douyu_checkin_unconfirmed");
        assert!(!server_error.retryable);

        let unauthorized = response_status_error(StatusCode::UNAUTHORIZED).unwrap();
        assert_eq!(unauthorized.code, "douyu_checkin_auth_required");

        let rejected_status = response_status_error(StatusCode::BAD_REQUEST).unwrap();
        assert_eq!(rejected_status.code, "douyu_checkin_rejected");
        assert!(rejected_status.message.contains("HTTP 400"));
        for status in [
            StatusCode::FOUND,
            StatusCode::REQUEST_TIMEOUT,
            StatusCode::INTERNAL_SERVER_ERROR,
        ] {
            let error = response_status_error(status).unwrap();
            assert_eq!(error.code, "douyu_checkin_unconfirmed", "{status:?}");
            assert!(!error.retryable);
        }
        assert!(response_status_error(StatusCode::OK).is_none());
    }

    #[test]
    fn unconfirmed_errors_are_not_retryable() {
        for error in [
            unconfirmed(),
            rejected_business(1),
            rejected_http(StatusCode::BAD_REQUEST),
        ] {
            assert!(!error.retryable);
        }
        assert!(network_error().retryable);
    }

    #[test]
    fn outcome_serializes_as_checked_or_already() {
        assert_eq!(
            serde_json::to_value(DailyCheckinOutcome::Checked).unwrap(),
            json!("checked")
        );
        assert_eq!(
            serde_json::to_value(DailyCheckinOutcome::AlreadyChecked).unwrap(),
            json!("already")
        );
    }
}
