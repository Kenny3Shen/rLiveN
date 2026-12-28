import type { VideoCard } from "rlive-native";

export type VideoWorkKind = "ugc" | "pgc" | "acfun";
type VideoWorkRoute = { kind: VideoWorkKind | "acfun-article"; id: string; partId?: string };
export type VideoSearchRoute = { kind: "search"; site: "bilibili" | "acfun"; keyword: string };

export type VideoRoute =
  | { kind: "favorites" }
  | VideoSearchRoute
  | VideoWorkRoute
  | { kind: "author"; id: string; title: string }
  | { kind: "shorts"; id: string; initial?: VideoCard; resume?: number };

export function videoWorkKind(kind: string): kind is VideoWorkKind {
  return kind === "ugc" || kind === "pgc" || kind === "acfun";
}

export function workRoute(kind: string, id: string): VideoWorkRoute | null {
  if (!id || (!videoWorkKind(kind) && kind !== "acfun-article")) return null;
  return { kind, id };
}

export function parseVideoRoute(input: string): VideoRoute | null {
  let keyword = input.trim();
  if (/^https?:\/\//i.test(keyword)) {
    try {
      const url = new URL(keyword);
      if (url.username || url.password) return null;
      const host = url.hostname.toLowerCase();
      if (!["bilibili.com", "www.bilibili.com", "m.bilibili.com", "acfun.cn", "www.acfun.cn", "m.acfun.cn"].includes(host)) return null;
      keyword = url.pathname.split("/").filter(Boolean).at(-1) ?? "";
    } catch { return null; }
  }
  if (/^(BV[0-9A-Za-z]{10}|av\d+)$/i.test(keyword)) return { kind: "ugc", id: /^(av)/i.test(keyword) ? keyword.toLowerCase() : `BV${keyword.slice(2)}` };
  if (/^(ep|ss)\d+$/i.test(keyword)) return { kind: "pgc", id: keyword.toLowerCase() };
  if (/^ac\d+$/i.test(keyword)) return { kind: "acfun", id: keyword.slice(2) };
  if (/^aa\d+$/i.test(keyword)) return { kind: "acfun-article", id: keyword.slice(2) };
  return null;
}

export function videoPageId(kind: VideoWorkRoute["kind"], id: string): string {
  if (kind === "acfun-article") return "aa" + id.replace(/^aa/i, "");
  if (kind === "acfun") return "ac" + id.replace(/^ac/i, "");
  if (kind === "pgc" && /^\d+$/.test(id)) return "ss" + id;
  return id;
}

export function videoPageUrl(kind: VideoWorkRoute["kind"], id: string): string {
  const pageId = encodeURIComponent(videoPageId(kind, id));
  if (kind === "acfun-article") return "https://www.acfun.cn/a/" + pageId;
  if (kind === "acfun") return "https://www.acfun.cn/v/" + pageId;
  if (kind === "pgc") return "https://www.bilibili.com/bangumi/play/" + pageId;
  return "https://www.bilibili.com/video/" + pageId;
}
