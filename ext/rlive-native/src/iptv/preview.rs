use reqwest::{Url, header};
use rlive_stream_proxy::MediaFormat;

use super::{IptvChannelCheck, PlaybackProtocol};

fn media_format(
    upstream: &Url,
    protocol: PlaybackProtocol,
    windows: bool,
) -> Result<MediaFormat, String> {
    if !matches!(upstream.scheme(), "http" | "https") {
        return Err("频道地址需使用 HTTP 或 HTTPS".into());
    }
    match protocol {
        PlaybackProtocol::Hls => Ok(MediaFormat::Hls),
        PlaybackProtocol::Native => {
            let path = upstream.path().to_ascii_lowercase();
            if path.ends_with(".mp4") {
                Ok(MediaFormat::Mp4)
            } else if windows
                && [".webm", ".m4v", ".mov", ".mkv"]
                    .iter()
                    .any(|ext| path.ends_with(ext))
            {
                Ok(MediaFormat::Raw)
            } else {
                Err("暂不支持此媒体格式".into())
            }
        }
        PlaybackProtocol::Flv | PlaybackProtocol::MpegTs if windows => Ok(MediaFormat::Raw),
        _ => Err("暂不支持此频道协议".into()),
    }
}

pub(super) fn channel_protocol(
    url: &str,
    protocol: rlive_iptv::PlaybackProtocol,
) -> PlaybackProtocol {
    if !cfg!(windows) || protocol != rlive_iptv::PlaybackProtocol::Unknown {
        return protocol.into();
    }
    let Ok(upstream) = Url::parse(url) else {
        return PlaybackProtocol::Unknown;
    };
    if media_format(&upstream, PlaybackProtocol::Native, true).is_ok() {
        return PlaybackProtocol::Native;
    }
    if upstream.path().to_ascii_lowercase().ends_with(".m2ts")
        || upstream.query_pairs().any(|(key, value)| {
            matches!(key.as_ref(), "type" | "format") && value.eq_ignore_ascii_case("ts")
        })
    {
        return PlaybackProtocol::MpegTs;
    }
    PlaybackProtocol::Unknown
}

pub(super) async fn open(
    channel: IptvChannelCheck,
    protocol: PlaybackProtocol,
) -> Result<String, String> {
    let upstream = Url::parse(&channel.url).map_err(|_| "频道地址无效")?;
    let format = media_format(&upstream, protocol, cfg!(windows))?;
    let mut headers = header::HeaderMap::new();
    for (name, value) in [
        (header::USER_AGENT, channel.user_agent),
        (header::REFERER, channel.referer),
    ] {
        if let Some(value) = value {
            headers.insert(name, value.parse().map_err(|_| "频道请求头无效")?);
        }
    }
    let route = crate::configured_proxy_route().map_err(|error| error.to_string())?;
    crate::open_media(&route, upstream, format, headers).await
}

pub(super) fn close(local_url: &str) {
    crate::close_media(local_url);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_previously_unknown_channel_formats_on_windows() {
        use PlaybackProtocol::*;
        for (path, expected) in [
            ("live.m2ts", MpegTs),
            ("live?type=ts", MpegTs),
            ("movie.mov", Native),
            ("movie.mkv", Native),
            ("live", Unknown),
        ] {
            let url = format!("https://example.test/{path}");
            assert_eq!(
                channel_protocol(&url, rlive_iptv::PlaybackProtocol::Unknown),
                if cfg!(windows) { expected } else { Unknown }
            );
        }
    }

    #[test]
    fn only_windows_passes_additional_http_media_through_unchanged() {
        use PlaybackProtocol::*;
        let format = |path: &str, protocol, windows| {
            let url = Url::parse(&format!("https://example.test/{path}")).unwrap();
            media_format(&url, protocol, windows)
        };
        for (path, protocol) in [
            ("live.flv", Flv),
            ("live?type=mpegts", MpegTs),
            ("movie.WebM?key=value", Native),
            ("movie.mkv", Native),
            ("movie.mov", Native),
            ("movie.m4v", Native),
        ] {
            assert_eq!(format(path, protocol, true).unwrap(), MediaFormat::Raw);
            assert!(format(path, protocol, false).is_err());
        }
        for windows in [false, true] {
            assert_eq!(format("live.m3u8", Hls, windows).unwrap(), MediaFormat::Hls);
            assert_eq!(
                format("movie.MP4", Native, windows).unwrap(),
                MediaFormat::Mp4
            );
            assert!(format("stream", Unknown, windows).is_err());
            assert!(format("list.mpd", Native, windows).is_err());
            let local = Url::parse("file:///video.flv").unwrap();
            assert!(media_format(&local, Flv, windows).is_err());
        }
    }
}
