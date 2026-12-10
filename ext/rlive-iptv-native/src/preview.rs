use reqwest::{Url, header};
use rlive_stream_proxy::MediaFormat;

use crate::{IptvChannelCheck, PlaybackProtocol};

pub(super) async fn open(
    channel: IptvChannelCheck,
    protocol: PlaybackProtocol,
) -> Result<String, String> {
    let upstream = Url::parse(&channel.url).map_err(|_| "频道地址无效")?;
    let format = match protocol {
        PlaybackProtocol::Hls => MediaFormat::Hls,
        PlaybackProtocol::Native => MediaFormat::Mp4,
        _ => return Err("仅支持 HLS 或 MP4 频道".into()),
    };
    let mut headers = header::HeaderMap::new();
    for (name, value) in [
        (header::USER_AGENT, channel.user_agent),
        (header::REFERER, channel.referer),
    ] {
        if let Some(value) = value {
            headers.insert(name, value.parse().map_err(|_| "频道请求头无效")?);
        }
    }
    let route = rlive_native::configured_proxy_route().map_err(|error| error.to_string())?;
    rlive_native::open_media(&route, upstream, format, headers).await
}

pub(super) fn close(local_url: &str) {
    rlive_native::close_media(local_url);
}
