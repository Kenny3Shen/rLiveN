import { computed, reduceMotion, Text, View } from "nsh";
import type { VideoDanmakuItem } from "rlive-native";
import type { PlaybackClock } from "../player/SeekablePlayer";

type CaptionCue = { start: number; end: number; text: string };

function clockSeconds(time: string): number {
  return time.replace(",", ".").split(":").reduce((result, part) => result * 60 + Number(part), 0);
}

export function readCaptionCues(source: string): CaptionCue[] {
  if (!source || source.length > 2 * 1024 * 1024) return [];
  if (source.trimStart().startsWith("{")) {
    try {
      const parsed: { body?: { from: number; to: number; content: string }[] } = JSON.parse(source);
      return (parsed.body ?? []).filter((cue) => typeof cue.content === "string" && Number.isFinite(cue.from) && cue.to > cue.from)
        .map((cue) => ({ start: cue.from, end: cue.to, text: cue.content }));
    } catch { return []; }
  }
  const cues: CaptionCue[] = [];
  for (const block of source.trim().split(/\r?\n\s*\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const timeIndex = lines.findIndex((line) => line.includes("-->"));
    if (timeIndex < 0) continue;
    const [startText, endText] = lines[timeIndex].trim().split(/\s+-->\s+/);
    if (!startText || !endText) continue;
    const start = clockSeconds(startText);
    const end = clockSeconds(endText.split(/\s+/)[0]);
    const text = lines.slice(timeIndex + 1).join("\n").replace(/<[^>]*>/g, "");
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) cues.push({ start, end, text });
  }
  return cues;
}

function firstAtOrAfter(entries: readonly VideoDanmakuItem[], milliseconds: number): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (entries[mid].progressMs >= milliseconds) high = mid;
    else low = mid + 1;
  }
  return low;
}

export function VideoOverlays(props: {
  clock: () => PlaybackClock;
  danmaku: readonly VideoDanmakuItem[];
  captions: readonly CaptionCue[];
}) {
  const cue = computed(() => {
    const clock = props.clock();
    return clock.advanced ? props.captions.find(({ start, end }) => start <= clock.position && clock.position < end)?.text : undefined;
  });
  const moving = () => !reduceMotion();
  const lifespan = () => moving() ? 6_000 : 2_000;
  const visible = computed(() => {
    const clock = props.clock();
    if (!clock.advanced || !props.danmaku.length) return [];
    const now = clock.position * 1000;
    const end = firstAtOrAfter(props.danmaku, now + 1);
    const start = Math.max(end - 8, firstAtOrAfter(props.danmaku, now - lifespan()));
    return props.danmaku.slice(start, end).map((item, index) => ({ item, lane: (start + index) % 8 }));
  });
  return (
    <View class="absolute inset-0 overflow-hidden" style={{ pointerEvents: "none" }} accessibilityElementsHidden>
      <Each of={visible()} key={(entry) => `${entry.item.id}:${entry.item.progressMs}`}>
        {(entry) => (
          <View class="absolute max-w-3/4" style={{
            top: 32 + 24 * entry().lane,
            left: moving() && entry().item.mode !== 4 && entry().item.mode !== 5
              ? `${100 - (props.clock().position * 1000 - entry().item.progressMs) / lifespan() * 145}%`
              : "10%",
          }}>
            <Text class="truncate rounded-sm bg-media-stage/55 px-1 text-sm font-semibold text-media-controls-foreground">{entry().item.content}</Text>
          </View>
        )}
      </Each>
      <If when={cue()}>
        {(text) => <View class="absolute inset-x-8 bottom-16 items-center"><Text class="line-clamp-3 rounded-md bg-media-stage/80 px-3 py-1 text-center text-lg text-media-controls-foreground">{text()}</Text></View>}
      </If>
    </View>
  );
}
