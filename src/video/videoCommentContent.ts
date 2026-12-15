import type { VideoCommentEmote } from "rlive-native";
import { videoTextLinks, type VideoTextRun } from "./videoTextLinks";

type CommentRun = VideoTextRun & { emoteUrl?: string };

export function videoCommentRuns(
  content: string,
  emotes: readonly VideoCommentEmote[] | undefined,
  includeTimes: boolean,
): CommentRun[] {
  const linked = videoTextLinks(content, includeTimes);
  if (!emotes?.length) return linked;

  const urls = new Map(emotes.map(({ text, url }) => [text, url]));
  const runs: CommentRun[] = [];
  for (const run of linked) {
    if (run.url || run.seconds !== undefined) {
      runs.push(run);
      continue;
    }
    let cursor = 0;
    for (const match of run.text.matchAll(/\[[^\[\]\r\n]+\]/gu)) {
      const emoteUrl = urls.get(match[0]);
      if (!emoteUrl) continue;
      if (match.index > cursor) runs.push({ text: run.text.slice(cursor, match.index) });
      runs.push({ text: match[0], emoteUrl });
      cursor = match.index + match[0].length;
    }
    if (cursor < run.text.length) runs.push({ text: run.text.slice(cursor) });
  }
  return runs;
}
