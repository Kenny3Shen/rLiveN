import { platform } from "nsh";
import { isHttpUrl } from "../features/iptv/playlistSource";
import { inferPlaybackProtocol } from "../lib/playUrl";
import type { IptvChannel } from "./types";

export type IptvPlaybackSupport =
  | { playable: true; reason: null }
  | { playable: false; reason: string };

export type DirectMediaProtocol = Exclude<IptvChannel["protocol"], "unknown">;

const NATIVE_PATH = /\.(?:webm|mov|m4v|mkv)$/i;
const UNSUPPORTED_DIRECT_PATH = /\.(?:mpd|avi|wmv|mpg|mpeg)$/i;

function nativePathSupported(path: string, windows: boolean): boolean {
  return /\.mp4$/i.test(path) || (windows && NATIVE_PATH.test(path));
}

/** 无明确格式时沿用 HLS 默认值。 */
export function directMediaProtocol(url: string, windows = platform.os === "windows"): DirectMediaProtocol | null {
  const value = url.trim();
  if (!isHttpUrl(value)) return null;

  const { pathname, searchParams } = new URL(value);
  const formats = [searchParams.get("format"), searchParams.get("type")];
  if (UNSUPPORTED_DIRECT_PATH.test(pathname) || formats.some((format) => /^(?:dash|mpd)$/i.test(format ?? ""))) return null;
  if (nativePathSupported(pathname, windows)) return "native";
  if (NATIVE_PATH.test(pathname) || formats.some((format) => /^webm$/i.test(format ?? ""))) return null;
  const protocol = inferPlaybackProtocol(value, { fallback: "hls" });
  if (protocol === "native") return null;
  return protocol === "hls" || windows ? protocol : null;
}

export function directPlaybackSupport(url: string): IptvPlaybackSupport {
  const value = url.trim();
  if (!isHttpUrl(value)) {
    return { playable: false, reason: "直链需使用 http:// 或 https:// 地址" };
  }
  if (directMediaProtocol(value) === null) {
    return {
      playable: false,
      reason: "暂不支持此直链格式，请更换媒体地址",
    };
  }
  return { playable: true, reason: null };
}

export function iptvPlaybackSupport(channel: IptvChannel): IptvPlaybackSupport {
  if (!isHttpUrl(channel.url)) return { playable: false, reason: "频道地址需使用 HTTP 或 HTTPS" };
  switch (channel.protocol) {
    case "hls":
      return { playable: true, reason: null };
    case "native":
      return nativePathSupported(new URL(channel.url).pathname, platform.os === "windows")
        ? { playable: true, reason: null }
        : { playable: false, reason: "暂不支持此媒体格式" };
    case "flv":
    case "mpeg_ts":
      return platform.os === "windows"
        ? { playable: true, reason: null }
        : { playable: false, reason: "暂不支持此频道协议" };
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
