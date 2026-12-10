import { isHttpUrl } from "../features/iptv/playlistSource";
import { inferPlaybackProtocol } from "../lib/playUrl";
import type { IptvChannel } from "./types";

export type IptvPlaybackSupport =
  | { playable: true; reason: null }
  | { playable: false; reason: string };

export type DirectMediaProtocol = "hls" | "native";

const UNSUPPORTED_DIRECT_PATH = /\.(?:flv|ts|m2ts|webm|mov|m4v|mkv|mpd|avi|wmv|mpg|mpeg)$/i;
const UNSUPPORTED_DIRECT_FORMAT = /^(?:flv|ts|mpegts|webm|dash|mpd)$/i;

function isVerifiedNativeMedia(url: string): boolean {
  try {
    const path = new URL(url).pathname.toLowerCase();
    return path.endsWith(".mp4");
  } catch {
    return /\.mp4(?:[?#]|$)/i.test(url);
  }
}

/** 无明确格式时沿用旧版 HLS 默认值；不把已知不兼容格式交给原生播放器。 */
export function directMediaProtocol(url: string): DirectMediaProtocol | null {
  const value = url.trim();
  if (!isHttpUrl(value)) return null;

  const { pathname, searchParams } = new URL(value);
  if (
    UNSUPPORTED_DIRECT_PATH.test(pathname) ||
    UNSUPPORTED_DIRECT_FORMAT.test(searchParams.get("format") ?? "") ||
    UNSUPPORTED_DIRECT_FORMAT.test(searchParams.get("type") ?? "")
  ) return null;

  if (/\.mp4$/i.test(pathname)) return "native";
  return inferPlaybackProtocol(value, { fallback: "hls" }) === "hls" ? "hls" : null;
}

export function directPlaybackSupport(url: string): IptvPlaybackSupport {
  const value = url.trim();
  if (!isHttpUrl(value)) {
    return { playable: false, reason: "直链需使用 http:// 或 https:// 地址" };
  }
  if (directMediaProtocol(value) === null) {
    return {
      playable: false,
      reason: "Windows 直链播放仅确认支持 HTTP(S) HLS 与 MP4；FLV、MPEG-TS、WebM 等格式暂不支持",
    };
  }
  return { playable: true, reason: null };
}

/**
 * 只放行 Windows 原生播放器已有实验证据的协议。
 *
 * `integration/media-probe` 覆盖 HTTP MP4 与 HTTP HLS（含滑动直播），
 * HTTP FLV 被 Media Foundation 拒绝；M4V、裸 MPEG-TS、WebM 和未知协议没有可播证据。
 * HLS 和 MP4 都走回环媒体中继。
 */
export function iptvPlaybackSupport(channel: IptvChannel): IptvPlaybackSupport {
  switch (channel.protocol) {
    case "hls":
      return { playable: true, reason: null };
    case "native":
      return isVerifiedNativeMedia(channel.url)
        ? { playable: true, reason: null }
        : { playable: false, reason: "该原生媒体格式未在 Windows 原生播放器验证，暂不支持" };
    case "flv":
      return { playable: false, reason: "FLV 需要 MSE 播放，原生播放器暂不支持" };
    case "mpeg_ts":
      return { playable: false, reason: "裸 MPEG-TS 未在 Windows 原生播放器验证，暂不支持" };
    case "unknown":
      return { playable: false, reason: "无法确认频道协议，暂不支持" };
  }
}

export function protocolLabel(protocol: IptvChannel["protocol"]): string {
  switch (protocol) {
    case "hls":
      return "HLS";
    case "native":
      return "原生媒体";
    case "flv":
      return "FLV";
    case "mpeg_ts":
      return "MPEG-TS";
    case "unknown":
      return "未知协议";
  }
}
