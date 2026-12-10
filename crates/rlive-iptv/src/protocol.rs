use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
#[derive(Default)]
pub enum PlaybackProtocol {
    Flv,
    Hls,
    MpegTs,
    Native,
    #[default]
    Unknown,
}

impl PlaybackProtocol {
    /// 在上游响应未给出显式元数据时推断传输方式。
    /// 站点适配器应优先使用显式元数据。
    pub fn infer_from_url(url: &str) -> Self {
        let lower = url.to_ascii_lowercase();
        if lower.contains(".m3u8")
            || ["/hls/", "?hls=", "&hls=", "format=hls", "type=hls"]
                .iter()
                .any(|marker| lower.contains(marker))
        {
            Self::Hls
        } else if lower.contains(".flv")
            || ["format=flv", "type=flv"]
                .iter()
                .any(|marker| lower.contains(marker))
        {
            Self::Flv
        } else if lower.contains(".ts")
            || ["format=mpegts", "type=mpegts"]
                .iter()
                .any(|marker| lower.contains(marker))
        {
            Self::MpegTs
        } else if [".mp4", ".webm", ".m4v"]
            .iter()
            .any(|suffix| lower.contains(suffix))
        {
            Self::Native
        } else {
            Self::Unknown
        }
    }
}

#[cfg(test)]
mod tests {
    use super::PlaybackProtocol;

    #[test]
    fn keeps_ipc_wire_names_and_inference_rules() {
        for (protocol, wire_name) in [
            (PlaybackProtocol::Flv, "flv"),
            (PlaybackProtocol::Hls, "hls"),
            (PlaybackProtocol::MpegTs, "mpeg_ts"),
            (PlaybackProtocol::Native, "native"),
            (PlaybackProtocol::Unknown, "unknown"),
        ] {
            assert_eq!(
                serde_json::to_string(&protocol).unwrap(),
                format!("\"{wire_name}\"")
            );
        }

        for (url, expected) in [
            ("https://example.test/live.m3u8", PlaybackProtocol::Hls),
            ("https://example.test/live.flv", PlaybackProtocol::Flv),
            ("https://example.test/live.ts", PlaybackProtocol::MpegTs),
            ("https://example.test/live.mp4", PlaybackProtocol::Native),
            ("https://example.test/live", PlaybackProtocol::Unknown),
        ] {
            assert_eq!(PlaybackProtocol::infer_from_url(url), expected);
        }
    }
}
