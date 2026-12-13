import { findVideoTimes } from "./videoCommentTime";

export type VideoTextRun = { text: string; url?: string; seconds?: number };

const URL_PATTERN = /(?<![A-Za-z\d_@.])(?:https?:\/\/|www\.)[^\s<>"“”‘’，。！？；：、）》】」』]+/giu;
const TRAILING_PUNCTUATION = /[.,!?;:'"。，！？；：、）》】」』]+$/u;

function trimUrlEnd(value: string): string {
  let result = value;
  while (true) {
    const trimmed = result.replace(TRAILING_PUNCTUATION, "");
    if (trimmed.endsWith(")") && trimmed.split(")").length > trimmed.split("(").length) {
      result = trimmed.slice(0, -1);
    } else if (trimmed.endsWith("]") && trimmed.split("]").length > trimmed.split("[").length) {
      result = trimmed.slice(0, -1);
    } else {
      return trimmed;
    }
  }
}

export function videoHttpUrl(value: string): string | undefined {
  const url = /^www\./i.test(value) ? `https://${value}` : value;
  if (!/^https?:\/\//i.test(url)) return;
  try {
    if (new URL(url).hostname) return url;
  } catch {
    return;
  }
}

export function videoTextLinks(content: string, includeTimes = false): VideoTextRun[] {
  const runs: VideoTextRun[] = [];
  let cursor = 0;

  function appendText(text: string) {
    let offset = 0;
    if (includeTimes) {
      for (const time of findVideoTimes(text)) {
        if (time.start > offset) runs.push({ text: text.slice(offset, time.start) });
        runs.push({ text: time.label, seconds: time.seconds });
        offset = time.end;
      }
    }
    if (offset < text.length) runs.push({ text: text.slice(offset) });
  }

  for (const match of content.matchAll(URL_PATTERN)) {
    const text = trimUrlEnd(match[0]);
    const url = videoHttpUrl(text);
    if (!url) continue;
    const start = match.index;
    if (start > cursor) appendText(content.slice(cursor, start));
    runs.push({ text, url });
    cursor = start + text.length;
  }
  if (cursor < content.length) appendText(content.slice(cursor));
  return runs;
}
