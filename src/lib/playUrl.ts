import type { PlaybackProtocol } from "rlive-iptv-native";

type InferredPlaybackProtocol = Exclude<PlaybackProtocol, "unknown">;

type PlaybackProtocolInferenceOptions = {
  /** 无协议后缀时的业务默认值：直播通常按 FLV，IPTV 通常按 HLS。 */
  fallback?: "flv" | "hls";
};

/** 从 URL 推断传输协议；显式的协议字段应由调用方优先处理。 */
export function inferPlaybackProtocol(
  url: string,
  { fallback = "flv" }: PlaybackProtocolInferenceOptions = {},
): InferredPlaybackProtocol {
  if (/\.m3u8(?:[?#]|$)|(?:[/?&=_-])hls(?:[/?&=_-]|$)/i.test(url)) return "hls";
  if (/\.flv(?:[?#]|$)|[?&](?:format|type)=flv(?:[&#]|$)/i.test(url)) return "flv";
  if (/\.(?:ts|m2ts)(?:[?#]|$)|[?&](?:format|type)=(?:ts|mpegts)(?:[&#]|$)/i.test(url))
    return "mpeg_ts";
  if (/\.(?:mp4|m4v|webm|mov)(?:[?#]|$)/i.test(url)) return "native";
  return fallback;
}
