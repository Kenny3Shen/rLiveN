#[cfg(any(windows, target_os = "android", test))]
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use reqwest::Url;
use rlive_settings::proxy::ProxyRoute;
use rlive_video::VideoPlayback;

use crate::live::direct::{Network, http_url, network, supports_route};

pub(super) const PREFIX: &str = "rlive-vod:";

#[cfg_attr(not(any(windows, target_os = "android", test)), allow(dead_code))]
pub(crate) struct Source {
    pub(crate) url: Url,
    pub(crate) audio: Option<Url>,
    pub(crate) hls: bool,
    pub(crate) network: Network,
    closed: AtomicBool,
}

impl Source {
    pub(super) fn new(play: &VideoPlayback, route: &ProxyRoute) -> Option<Self> {
        if !supports_route(route) || play.headers.len() != 2 {
            return None;
        }
        let headers = super::header_map(&play.headers).ok()?;
        let referrer = headers.get(reqwest::header::REFERER)?.to_str().ok()?;
        let (url, audio, hls) = match (referrer, play.mode.as_str(), play.protocol.as_str()) {
            ("https://www.bilibili.com", "native", "mp4") => (http_url(&play.url)?, None, false),
            ("https://www.acfun.cn/", "native", "hls") => (http_url(&play.url)?, None, true),
            ("https://www.bilibili.com", "dash", "dash") => {
                let track =
                    |role| http_url(&play.tracks.iter().find(|track| track.role == role)?.url);
                let video = track("video")?;
                let audio = track("audio")?;
                network(&audio, false, &headers, route, None)?;
                if route.upstream_for_url(&video) != route.upstream_for_url(&audio) {
                    return None;
                }
                (video, Some(audio), false)
            }
            _ => return None,
        };
        Some(Self {
            network: network(&url, hls, &headers, route, None)?,
            url,
            audio,
            hls,
            closed: AtomicBool::new(false),
        })
    }

    pub(super) fn close(&self) {
        self.closed.store(true, Ordering::Release);
    }

    pub(crate) fn closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
}

#[cfg(any(windows, target_os = "android", test))]
pub(crate) fn resolve(handle: &str, mode: &str) -> Option<Arc<Source>> {
    if !matches!(mode, "vod" | "short") {
        return None;
    }
    let session = super::playback(handle.strip_prefix(PREFIX)?).ok()?;
    session.direct.clone().filter(|source| !source.closed())
}

#[cfg(test)]
mod tests {
    use super::super::{Video, open_playback, playback, playback_audio_url};
    use super::*;
    use rlive_video::VideoPlaybackTrack;

    fn mp4() -> VideoPlayback {
        VideoPlayback {
            mode: "native".into(),
            protocol: "mp4".into(),
            url: "https://cdn.example.org/media.mp4".into(),
            headers: [
                ("Referer".into(), "https://www.bilibili.com".into()),
                ("User-Agent".into(), "test".into()),
            ]
            .into(),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn dash_requires_two_valid_tracks_and_keeps_signed_urls_native() {
        let mut play = VideoPlayback {
            mode: "dash".into(),
            protocol: "dash".into(),
            tracks: ["video", "audio"]
                .map(|role| VideoPlaybackTrack {
                    role: role.into(),
                    url: format!("https://cdn.example.org/{role}.m4s?part=1"),
                    ..Default::default()
                })
                .into(),
            ..mp4()
        };
        let response = open_playback(play.clone(), ProxyRoute::Direct, true)
            .await
            .unwrap();
        assert!(response.url.starts_with(PREFIX));
        assert_eq!(response.video_url, response.url);
        assert!(
            response.headers.is_empty()
                && response.audio_url.is_empty()
                && response.tracks.is_empty()
        );
        assert!(resolve(&response.url, "live").is_none());
        let source = resolve(&response.url, "vod").unwrap();
        assert_eq!(source.network.user_agent, "test");
        assert_eq!(source.url.as_str(), play.tracks[0].url);
        assert_eq!(source.audio.as_ref().unwrap().as_str(), play.tracks[1].url);
        assert!(
            playback(&response.session_id)
                .unwrap()
                .relay
                .get()
                .is_none()
        );
        Video::close(response.session_id);
        assert!(source.closed());
        assert!(resolve(&response.url, "vod").is_none());
        play.tracks[1].url = "http://localhost/a.m4s".into();
        assert!(Source::new(&play, &ProxyRoute::Direct).is_none());
        play.tracks.pop();
        assert!(Source::new(&play, &ProxyRoute::Direct).is_none());
    }

    #[test]
    fn acfun_hls_only_uses_supported_headers_and_routes() {
        let mut play = mp4();
        play.protocol = "hls".into();
        play.url = "https://cdn.example.org/video.m3u8".into();
        play.headers
            .insert("Referer".into(), "https://www.acfun.cn/".into());
        assert!(Source::new(&play, &ProxyRoute::Direct).unwrap().hls);
        assert!(
            Source::new(
                &play,
                &ProxyRoute::Custom("http://proxy.example.org".into())
            )
            .is_none()
        );
        play.headers.insert("Cookie".into(), "unused".into());
        assert!(Source::new(&play, &ProxyRoute::Direct).is_none());
    }

    #[tokio::test]
    async fn fallback_and_dubbing_share_one_lazy_relay() {
        let response = open_playback(mp4(), ProxyRoute::Direct, true)
            .await
            .unwrap();
        assert!(resolve(&response.url, "short").is_some());
        let (relay, audio) = tokio::join!(
            Video::fallback(response.url.clone()),
            playback_audio_url(&response.session_id)
        );
        let relay = relay.unwrap();
        assert!(relay.starts_with("http://127.0.0.1:"));
        assert_eq!(relay, audio.unwrap());
        Video::close(response.session_id);
        assert!(Video::fallback(response.url).await.is_err());
    }
}
