use reqwest::header::{ORIGIN, REFERER, USER_AGENT};
use rlive_live::models::live::{LivePlayQuality, PlayUrl, PlaybackProtocol, SiteId};
use rlive_settings::proxy::ProxyRoute;
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use url::Url;
use uuid::Uuid;

const MAX_HANDLES: usize = 16;
const FLV_PREFIX: &str = "rlive-flv:";
const HLS_PREFIX: &str = "rlive-hls:";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Format {
    Flv,
    Hls,
    HlsTs,
    HlsFmp4,
}

impl Format {
    pub(crate) fn is_hls(self) -> bool {
        self != Self::Flv
    }
}

pub(crate) struct Source {
    pub(crate) url: Url,
    pub(crate) format: Format,
    shareable: bool,
    closed: AtomicBool,
    #[cfg(any(windows, target_os = "android", test))]
    pub(crate) network: Network,
}

#[cfg_attr(not(any(windows, target_os = "android", test)), allow(dead_code))]
pub(crate) struct Network {
    pub(crate) user_agent: String,
    pub(crate) referrer: String,
    pub(crate) origin: Option<&'static str>,
    #[cfg(any(windows, test))]
    pub(crate) proxy: String,
}

pub(crate) fn http_url(raw: &str) -> Option<Url> {
    let authority = raw.split_once("://")?.1.split(['/', '?', '#']).next()?;
    if authority.is_empty()
        || authority.contains('@')
        || raw.contains(['\\', ' '])
        || raw.chars().any(char::is_control)
    {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.port() != Some(0)
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

fn proxy_endpoint(raw: &str) -> Option<String> {
    let proxy = http_url(raw)?;
    if proxy.scheme() != "http" || proxy.path() != "/" || proxy.query().is_some() {
        return None;
    }
    Some(format!(
        "http://{}:{}",
        proxy.host_str()?,
        proxy.port_or_known_default()?
    ))
}

pub(crate) fn supports_route(route: &ProxyRoute) -> bool {
    supports_route_with(route, !cfg!(target_os = "android"))
}

fn supports_route_with(route: &ProxyRoute, allow_proxy: bool) -> bool {
    match route {
        ProxyRoute::Custom(_) => false,
        ProxyRoute::Direct | ProxyRoute::System(None) => true,
        ProxyRoute::System(Some(_)) if !allow_proxy => false,
        ProxyRoute::System(Some(system)) => [&system.http, &system.https]
            .into_iter()
            .flatten()
            .all(|endpoint| proxy_endpoint(endpoint).is_some()),
    }
}

pub(crate) fn supports_platform() -> bool {
    cfg!(any(windows, target_os = "android"))
}

pub(crate) fn network(
    url: &Url,
    hls: bool,
    headers: &reqwest::header::HeaderMap,
    route: &ProxyRoute,
    origin: Option<&'static str>,
) -> Option<Network> {
    if hls
        && let ProxyRoute::System(Some(system)) = route
        && (system.http != system.https || !system.bypass.is_empty())
    {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.');
    if host.is_empty()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|address| {
                let address = address.to_canonical();
                address.is_loopback() || address.is_unspecified()
            })
    {
        return None;
    }
    let user_agent = headers.get(USER_AGENT)?.to_str().ok()?;
    if user_agent.trim().is_empty()
        || user_agent.chars().any(char::is_control)
        || headers.contains_key(ORIGIN) != origin.is_some()
    {
        return None;
    }
    Some(Network {
        user_agent: user_agent.to_owned(),
        referrer: headers.get(REFERER)?.to_str().ok()?.to_owned(),
        origin,
        #[cfg(any(windows, test))]
        proxy: match route.upstream_for_url(url) {
            Some(endpoint) => proxy_endpoint(endpoint)?,
            None => rlive_settings::proxy::DIRECT_FFMPEG_PROXY.to_owned(),
        },
    })
}

impl Source {
    fn new(source: &PlayUrl, route: &ProxyRoute, from_account: bool) -> Option<Self> {
        if source.headers.len() != 2 || !supports_route(route) {
            return None;
        }
        let (format, origin) = source
            .source_id
            .strip_prefix("bilibili:")?
            .split_once(':')?;
        let format = match (source.protocol, format) {
            (PlaybackProtocol::Flv, "flv") if !from_account => Format::Flv,
            (PlaybackProtocol::Hls, "ts") => Format::HlsTs,
            (PlaybackProtocol::Hls, "fmp4") => Format::HlsFmp4,
            _ => return None,
        };
        let url = http_url(&source.url)?;
        if origin != url.origin().ascii_serialization() {
            return None;
        }
        let headers = super::source_headers(source).ok()?;
        if !matches!(
            headers.get(REFERER)?.to_str().ok()?,
            "https://live.bilibili.com" | "https://live.bilibili.com/"
        ) {
            return None;
        }
        Self::validated(url, format, &headers, route, None, !from_account)
    }

    fn live(
        source: &PlayUrl,
        prepared: &super::PreparedRoom,
        quality: &LivePlayQuality,
    ) -> Option<Self> {
        let detail = &prepared.detail;
        let room = &detail.room_id;
        let url = http_url(&source.url)?;
        let (format, referrer, origin) = match (&detail.site_id, source.protocol) {
            (SiteId::Douyu, PlaybackProtocol::Flv) => {
                let recovery = source.douyu_flv_recovery.as_ref()?;
                if !recovery.matches_quality(quality) || recovery.room_id != *room {
                    return None;
                }
                (Format::Flv, format!("https://www.douyu.com/{room}"), None)
            }
            (SiteId::Huya, PlaybackProtocol::Flv) => {
                super::HuyaFlvRecovery::new(detail, quality, source).ok()?;
                (
                    Format::Flv,
                    format!("https://www.huya.com/{room}"),
                    Some("https://www.huya.com"),
                )
            }
            (SiteId::Acfun, PlaybackProtocol::Flv) => {
                super::AcfunFlvRecovery::new(detail, quality, source).ok()?;
                (
                    Format::Flv,
                    "https://live.acfun.cn/".to_owned(),
                    Some("https://live.acfun.cn"),
                )
            }
            (SiteId::Douyin, PlaybackProtocol::Flv) => {
                (Format::Flv, format!("https://live.douyin.com/{room}"), None)
            }
            (SiteId::Douyin, PlaybackProtocol::Hls) => {
                (Format::Hls, format!("https://live.douyin.com/{room}"), None)
            }
            (SiteId::Twitch, PlaybackProtocol::Hls) => {
                let recovery = source.twitch_ad_recovery.as_ref()?;
                if recovery.selector != quality.data.get("selector")?.as_str()? {
                    return None;
                }
                (
                    Format::Hls,
                    format!("https://www.twitch.tv/{}", recovery.login),
                    None,
                )
            }
            (SiteId::Youtube, PlaybackProtocol::Hls) => {
                let video = quality.data.get("video_id")?.as_str()?;
                if !super::is_youtube_video_id(video)
                    || url.origin().ascii_serialization() != "https://manifest.googlevideo.com"
                {
                    return None;
                }
                (
                    Format::Hls,
                    format!("https://www.youtube.com/watch?v={video}"),
                    None,
                )
            }
            _ => return None,
        };
        if detail.site_id != SiteId::Acfun
            && super::public_room_url(&detail.site_id, &referrer).as_ref() != Some(&referrer)
        {
            return None;
        }
        let headers = super::source_headers(source).ok()?;
        if source.headers.len() != 2 + usize::from(origin.is_some())
            || headers.get(REFERER)?.to_str().ok()? != referrer
            || headers
                .get(ORIGIN)
                .map(|value| value.to_str())
                .transpose()
                .ok()?
                != origin
            || !supports_route(&prepared.route)
        {
            return None;
        }
        Self::validated(
            url,
            format,
            &headers,
            &prepared.route,
            origin,
            prepared.provider.can_share_source(&headers),
        )
    }

    fn validated(
        url: Url,
        format: Format,
        headers: &reqwest::header::HeaderMap,
        route: &ProxyRoute,
        origin: Option<&'static str>,
        shareable: bool,
    ) -> Option<Self> {
        let network = network(&url, format.is_hls(), headers, route, origin)?;
        #[cfg(not(any(windows, target_os = "android", test)))]
        let _ = network;
        Some(Self {
            #[cfg(any(windows, target_os = "android", test))]
            network,
            url,
            format,
            shareable,
            closed: AtomicBool::new(false),
        })
    }

    #[cfg(any(windows, test))]
    pub(crate) fn closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
}

#[derive(Default)]
struct Registry {
    entries: HashMap<String, Arc<Source>>,
    sealed: bool,
}

impl Registry {
    fn insert(&mut self, source: Source) -> Option<String> {
        if self.sealed || self.entries.len() >= MAX_HANDLES {
            return None;
        }
        let prefix = match source.format {
            Format::Flv => FLV_PREFIX,
            Format::Hls | Format::HlsTs | Format::HlsFmp4 => HLS_PREFIX,
        };
        let token = format!("{prefix}{}", Uuid::new_v4());
        self.entries.insert(token.clone(), Arc::new(source));
        Some(token)
    }

    #[cfg(any(windows, target_os = "android", test))]
    fn resolve(&self, token: &str, mode: &str) -> Option<Arc<Source>> {
        if mode != "live" {
            return None;
        }
        self.entries.get(token).cloned()
    }

    fn shareable_source(&self, token: &str) -> Option<String> {
        let source = self.entries.get(token)?;
        source.shareable.then(|| source.url.as_str().to_owned())
    }

    fn close(&mut self, token: &str) -> bool {
        let Some(source) = self.entries.remove(token) else {
            return false;
        };
        source.closed.store(true, Ordering::Release);
        true
    }

    fn close_all(&mut self) {
        self.sealed = true;
        for (_, source) in self.entries.drain() {
            source.closed.store(true, Ordering::Release);
        }
    }
}

fn registry() -> MutexGuard<'static, Registry> {
    static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(Mutex::default);
    REGISTRY.lock().unwrap_or_else(|error| error.into_inner())
}

fn request(source: &PlayUrl, prepared: &super::PreparedRoom) -> Option<Source> {
    let site = prepared.direct_bilibili()?;
    Source::new(source, &prepared.route, site.has_play_cookie())
}

pub(super) fn is_eligible(source: &PlayUrl, prepared: &super::PreparedRoom) -> bool {
    request(source, prepared).is_some()
}

pub(super) fn register(source: &PlayUrl, prepared: &super::PreparedRoom) -> Option<String> {
    registry().insert(request(source, prepared)?)
}

pub(super) fn live_eligible(
    source: &PlayUrl,
    prepared: &super::PreparedRoom,
    quality: &LivePlayQuality,
) -> bool {
    Source::live(source, prepared, quality).is_some()
}

pub(super) fn register_live(
    source: &PlayUrl,
    prepared: &super::PreparedRoom,
    quality: &LivePlayQuality,
) -> Option<String> {
    let request = Source::live(source, prepared, quality)?;
    #[cfg(all(windows, debug_assertions))]
    let lifetime = (prepared.detail.site_id == SiteId::Douyu)
        .then(|| {
            request
                .url
                .query_pairs()
                .find(|(key, _)| key == "expire")?
                .1
                .parse::<u32>()
                .ok()
        })
        .flatten();
    let token = registry().insert(request)?;
    #[cfg(all(windows, debug_assertions))]
    if let Some(seconds @ 1..=86400) = lifetime {
        crate::diagnostics::enqueue_live_start_stage(
            "斗鱼 FLV 声明有效期",
            u64::from(seconds) * 1000,
        );
    }
    Some(token)
}

fn is_direct(token: &str) -> bool {
    token.starts_with(FLV_PREFIX) || token.starts_with(HLS_PREFIX)
}

#[cfg(any(windows, target_os = "android"))]
pub(crate) fn resolve(token: &str, mode: &str) -> Option<Arc<Source>> {
    if !is_direct(token) {
        return None;
    }
    registry().resolve(token, mode)
}

pub(crate) fn shareable_source(token: &str) -> Option<String> {
    if !is_direct(token) {
        return None;
    }
    registry().shareable_source(token)
}

pub(crate) fn close(token: &str) -> bool {
    is_direct(token) && registry().close(token)
}

pub(crate) fn close_all() {
    registry().close_all();
}

#[cfg(test)]
mod tests {
    use super::*;
    use rlive_settings::proxy::{DIRECT_FFMPEG_PROXY, SystemProxy};

    fn candidate() -> PlayUrl {
        PlayUrl::inferred(
            "bilibili:flv:https://cdn.example",
            "线路 1",
            0,
            "https://cdn.example/stream.flv?token=example".to_owned(),
            HashMap::from([
                ("User-Agent".to_owned(), "test-agent".to_owned()),
                ("Referer".to_owned(), "https://live.bilibili.com".to_owned()),
            ]),
        )
    }

    fn hls_candidate(format: &str) -> PlayUrl {
        let mut source = candidate().with_protocol(PlaybackProtocol::Hls);
        source.source_id = format!("bilibili:{format}:https://cdn.example");
        source.url = "https://cdn.example/live.m3u8?token=example".into();
        source
    }

    #[test]
    fn accepts_only_matching_bilibili_hls_origins_and_public_headers() {
        for (format, expected) in [("ts", Format::HlsTs), ("fmp4", Format::HlsFmp4)] {
            let valid = hls_candidate(format);
            let request = Source::new(&valid, &ProxyRoute::Direct, false).unwrap();
            assert_eq!(request.format, expected);
            assert_eq!(request.network.user_agent, "test-agent");
            assert_eq!(request.network.referrer, "https://live.bilibili.com");
            assert_eq!(request.network.origin, None);
            assert_eq!(request.network.proxy, DIRECT_FFMPEG_PROXY);
            let mut registry = Registry::default();
            let token = registry.insert(request).unwrap();
            assert!(Uuid::parse_str(token.strip_prefix(HLS_PREFIX).unwrap()).is_ok());
            assert!(registry.resolve(&token, "preview").is_none());
            let lease = registry.resolve(&token, "live").unwrap();
            assert_eq!(lease.url.as_str(), valid.url);
            assert!(registry.close(&token));
            assert!(lease.closed());
            assert!(registry.shareable_source(&token).is_none());
        }
        for format in ["flv", "hls", "mp4", "ts:extra"] {
            assert!(Source::new(&hls_candidate(format), &ProxyRoute::Direct, false).is_none());
        }
        let mut invalid = hls_candidate("ts");
        invalid.url = "https://other.example/live.m3u8".into();
        assert!(Source::new(&invalid, &ProxyRoute::Direct, false).is_none());
        let mut private = hls_candidate("fmp4");
        private.headers.insert("Cookie".into(), "test".into());
        assert!(Source::new(&private, &ProxyRoute::Direct, false).is_none());
        assert!(Source::new(&private, &ProxyRoute::Direct, true).is_none());
    }

    #[test]
    fn account_handles_are_hls_only_and_never_shareable() {
        assert!(Source::new(&candidate(), &ProxyRoute::Direct, true).is_none());
        for format in ["ts", "fmp4"] {
            let mut registry = Registry::default();
            let hls = hls_candidate(format);
            let source = Source::new(&hls, &ProxyRoute::Direct, true).unwrap();
            let token = registry.insert(source).unwrap();
            let lease = registry.resolve(&token, "live").unwrap();
            assert_eq!(lease.url.as_str(), hls.url);
            assert!(registry.shareable_source(&token).is_none());
            registry.close_all();
            assert!(lease.closed());
            assert!(registry.resolve(&token, "live").is_none());
        }
    }

    #[test]
    #[cfg(not(target_os = "android"))]
    fn hls_requires_one_proxy_for_all_playlists_and_segments() {
        let valid = hls_candidate("fmp4");
        let endpoint = "http://127.0.0.1:8080";
        let mut system = SystemProxy {
            http: Some(endpoint.into()),
            https: Some(endpoint.into()),
            bypass: Vec::new(),
        };
        let request = |system: &SystemProxy| {
            Source::new(&valid, &ProxyRoute::System(Some(system.clone())), false)
        };
        assert_eq!(request(&system).unwrap().network.proxy, endpoint);
        system.bypass.push("*.segments.example".to_owned());
        assert!(request(&system).is_none());
        system.bypass.clear();
        system.https = Some("http://127.0.0.1:8081".into());
        assert!(request(&system).is_none());
        system.https = None;
        assert!(request(&system).is_none());
        assert!(Source::new(&valid, &ProxyRoute::Custom(endpoint.into()), false).is_none());
    }

    #[test]
    fn requires_public_bilibili_flv_and_only_its_playback_headers() {
        let valid = candidate();
        let request = Source::new(&valid, &ProxyRoute::Direct, false).unwrap();
        assert_eq!(request.format, Format::Flv);
        assert_eq!(request.network.user_agent, "test-agent");
        assert_eq!(request.network.referrer, "https://live.bilibili.com");
        let rejected =
            |source: &PlayUrl| assert!(Source::new(source, &ProxyRoute::Direct, false).is_none());
        rejected(&valid.clone().with_protocol(PlaybackProtocol::Hls));
        for identity in [
            "douyu:flv:https://cdn.example",
            "bilibili:flv:https://other.example",
        ] {
            let mut source = valid.clone();
            source.source_id = identity.to_owned();
            rejected(&source);
        }
        for raw in [
            "rtmp://cdn.example/live.flv",
            "http://localhost/live.flv",
            "https://a.localhost./live.flv",
            "https://[::1]/live.flv",
            "https://[::ffff:127.0.0.1]/live.flv",
            "https://127.0.0.1/live.flv",
            "https://0.0.0.0/live.flv",
            "https://user@cdn.example/live.flv",
            "https://@cdn.example/live.flv",
            "https://cdn.example/live.flv#fragment",
        ] {
            let mut source = valid.clone();
            let origin = Url::parse(raw).unwrap().origin().ascii_serialization();
            source.source_id = format!("bilibili:flv:{origin}");
            source.url = raw.to_owned();
            rejected(&source);
        }
        for (name, content) in [
            ("Cookie", "test"),
            ("authorization", "test"),
            ("Origin", "https://live.bilibili.com"),
            ("User-Agent", "test\r\nCookie: test"),
            ("Referer", "https://other.example/"),
        ] {
            let mut source = valid.clone();
            source.headers.insert(name.to_owned(), content.to_owned());
            rejected(&source);
        }
    }

    #[test]
    #[cfg(not(target_os = "android"))]
    fn resolves_http_proxy_and_disables_environment_fallback_for_direct_routes() {
        let valid = candidate();
        let proxy = |route| Source::new(&valid, &route, false).unwrap().network.proxy;
        assert_eq!(proxy(ProxyRoute::Direct), DIRECT_FFMPEG_PROXY);
        assert_eq!(proxy(ProxyRoute::System(None)), DIRECT_FFMPEG_PROXY);
        let mut system = SystemProxy {
            http: None,
            https: Some("http://127.0.0.1:8080/".to_owned()),
            bypass: Vec::new(),
        };
        assert_eq!(
            proxy(ProxyRoute::System(Some(system.clone()))),
            "http://127.0.0.1:8080"
        );
        system.bypass.push("*.example".to_owned());
        assert_eq!(proxy(ProxyRoute::System(Some(system))), DIRECT_FFMPEG_PROXY);
        assert!(!supports_route(&ProxyRoute::Custom(
            "http://proxy.example".to_owned()
        )));
        for endpoint in [
            "http://user@proxy.example",
            "https://proxy.example",
            "socks5://proxy.example",
            "http://proxy.example/path",
            "http://proxy.example/?query",
        ] {
            let route = ProxyRoute::System(Some(SystemProxy {
                https: Some(endpoint.to_owned()),
                ..Default::default()
            }));
            assert!(!supports_route(&route));
            assert!(Source::new(&valid, &route, false).is_none());
        }
    }

    #[test]
    fn supports_remount_and_revokes_all_leases_without_evicting_active_rooms() {
        let mut registry = Registry::default();
        let valid = candidate();
        let request = || Source::new(&valid, &ProxyRoute::Direct, false).unwrap();
        let token = registry.insert(request()).unwrap();
        assert!(Uuid::parse_str(token.strip_prefix(FLV_PREFIX).unwrap()).is_ok());
        assert!(registry.resolve(&valid.url, "live").is_none());
        for mode in ["preview", "iptv", "vod", "multi", ""] {
            assert!(registry.resolve(&token, mode).is_none());
        }
        let first = registry.resolve(&token, "live").unwrap();
        let remount = registry.resolve(&token, "live").unwrap();
        assert_eq!(
            registry.shareable_source(&token).as_deref(),
            Some(valid.url.as_str())
        );
        for _ in 1..MAX_HANDLES {
            registry.insert(request()).unwrap();
        }
        assert!(registry.insert(request()).is_none());
        assert!(!first.closed());
        assert!(registry.close(&token));
        assert!(!registry.close(&token));
        assert!(first.closed() && remount.closed());
        assert!(registry.resolve(&token, "live").is_none());
        assert!(registry.shareable_source(&token).is_none());
        let next = registry.insert(request()).unwrap();
        let active = registry.resolve(&next, "live").unwrap();
        let pending = request();
        registry.close_all();
        assert!(active.closed());
        assert!(registry.resolve(&next, "live").is_none());
        assert!(registry.insert(pending).is_none());
        assert!(registry.entries.is_empty());
    }

    #[test]
    fn android_rejects_configured_proxy_routes_for_direct_media() {
        let endpoint = "http://127.0.0.1:8080";
        let mut system = SystemProxy {
            http: Some(endpoint.into()),
            https: Some(endpoint.into()),
            bypass: Vec::new(),
        };
        let proxy = ProxyRoute::System(Some(system.clone()));
        assert!(supports_route_with(&proxy, true));
        assert!(!supports_route_with(&proxy, false));
        assert!(supports_route_with(&ProxyRoute::Direct, false));
        assert!(supports_route_with(&ProxyRoute::System(None), false));
        system.http = None;
        assert!(!supports_route_with(
            &ProxyRoute::System(Some(system)),
            false
        ));
        assert!(!supports_route_with(
            &ProxyRoute::Custom(endpoint.into()),
            false
        ));
    }
}
