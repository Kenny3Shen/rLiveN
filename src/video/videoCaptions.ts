import { computed, resource, signal } from "nsh";
import { LiveCaptions, Video, type VideoSubtitle } from "rlive-native";

export type CaptionCue = { start: number; end: number; text: string };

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

type TranslationLanguage = "zh" | "en";
type SecondaryCaption = { language: string; label: string; url?: string; translation?: TranslationLanguage };
type TrackLanguage = { language: string; family: string; automatic: boolean };

const EMPTY_CUES: readonly CaptionCue[] = [];
const WINDOW_SECONDS = 30;
const LOOKAHEAD_SECONDS = 12;
const MAX_BATCH_ITEMS = 32;
const MAX_BATCH_CHARS = 20_000;
const MAX_CUE_CHARS = 5_000;

const LANGUAGE_NAMES: Record<string, string> = {
  zh: "中文",
  "zh-cn": "简体中文",
  "zh-tw": "繁体中文",
  en: "英语",
  ja: "日语",
  ko: "韩语",
  es: "西班牙语",
  fr: "法语",
  de: "德语",
  ru: "俄语",
  pt: "葡萄牙语",
  it: "意大利语",
  nl: "荷兰语",
  pl: "波兰语",
  uk: "乌克兰语",
  tr: "土耳其语",
  ar: "阿拉伯语",
  hi: "印地语",
  th: "泰语",
  vi: "越南语",
  id: "印度尼西亚语",
  ms: "马来语",
};

export function languageName(language: string) {
  return LANGUAGE_NAMES[language] ?? language.toUpperCase();
}

function trackLanguage(track: VideoSubtitle): TrackLanguage | undefined {
  const normalized = track.lan.trim().toLowerCase().replace(/_/g, "-").replace(/-+/g, "-").replace(/^-+|-+$/g, "");
  if (!normalized) return undefined;
  let code = normalized;
  let automatic = false;
  if (code.startsWith("ai-")) {
    automatic = true;
    code = code.slice(3);
  }
  if (code.endsWith("-ai")) {
    automatic = true;
    code = code.slice(0, -3);
  }
  code = code.replace(/^-+|-+$/g, "");
  const [family, ...subtags] = code.split("-");
  if (!family) return undefined;
  if (family === "zh") {
    const traditional = subtags.includes("hant")
      || (!subtags.includes("hans") && (subtags.includes("tw") || subtags.includes("hk") || subtags.includes("mo")));
    return { language: traditional ? "zh-tw" : "zh-cn", family, automatic };
  }
  return { language: code, family, automatic };
}

function secondaryOptions(primary: VideoSubtitle, tracks: readonly VideoSubtitle[]): SecondaryCaption[] {
  const primaryLanguage = trackLanguage(primary);
  const groups = new Map<string, { track: VideoSubtitle; automatic: boolean }>();
  for (const track of tracks) {
    if (track === primary || !track.url.trim()) continue;
    const normalized = trackLanguage(track);
    if (!normalized || normalized.language === primaryLanguage?.language) continue;
    const group = groups.get(normalized.language);
    if (group) {
      if (group.automatic && !normalized.automatic) {
        group.track = track;
        group.automatic = false;
      }
    } else {
      groups.set(normalized.language, { track, automatic: normalized.automatic });
    }
  }
  const options: SecondaryCaption[] = [];
  for (const [language, { track }] of groups) {
    options.push({
      language,
      label: track.label.trim() || `${languageName(language)}字幕`,
      url: track.url.trim(),
    });
  }
  if (primaryLanguage?.family !== "zh" && !groups.has("zh-cn") && !groups.has("zh-tw")) {
    options.push({ language: "zh-cn", label: "Google 翻译为中文", translation: "zh" });
  }
  if (primaryLanguage?.family !== "en" && !options.some(({ language }) => language === "en" || language.startsWith("en-"))) {
    options.push({ language: "en", label: "Google 翻译为英语", translation: "en" });
  }
  return options;
}

async function translateCues(source: readonly CaptionCue[], language: TranslationLanguage, abort: AbortSignal) {
  const translated: CaptionCue[] = [];
  let batch: CaptionCue[] = [];
  let chars = 0;
  async function flush() {
    if (!batch.length || abort.aborted) return;
    const texts = await LiveCaptions.translateBatch(batch.map(({ text }) => text), "auto", language === "zh" ? "zh-CN" : "en");
    if (abort.aborted) return;
    if (texts.length !== batch.length || texts.some((text) => !text.trim())) throw new Error("Google 翻译返回的副字幕无效。");
    translated.push(...batch.map((cue, index) => ({ ...cue, text: texts[index] })));
    batch = [];
    chars = 0;
  }
  for (const cue of source) {
    if (abort.aborted) break;
    const text = cue.text.trim();
    if (!text || text.length > MAX_CUE_CHARS) continue;
    if (batch.length >= MAX_BATCH_ITEMS || chars + text.length > MAX_BATCH_CHARS) await flush();
    if (abort.aborted) break;
    batch.push({ ...cue, text });
    chars += text.length;
  }
  await flush();
  return translated;
}

export function createVideoSecondaryCaptions(props: {
  enabled: boolean;
  active: () => boolean;
  tracks: () => readonly VideoSubtitle[];
  primaryTrack: () => VideoSubtitle | undefined;
  primaryCues: () => readonly CaptionCue[] | undefined;
  position: () => number;
}) {
  const selection = signal<SecondaryCaption | null>(null);
  const options = computed(() => {
    const primary = props.enabled ? props.primaryTrack() : undefined;
    return primary?.url ? secondaryOptions(primary, props.tracks()) : [];
  });
  const platformTrack = resource(() => selection()?.url, async (url) => {
    const cues = readCaptionCues(await Video.subtitle(url));
    if (!cues.length) throw new Error("副字幕为空或格式不受支持。");
    return { url, cues };
  });
  const translationWindow = computed(() => Math.floor(props.position() / WINDOW_SECONDS) * WINDOW_SECONDS);
  const translationRequest = computed(() => {
    const option = selection();
    const target = option?.translation;
    if (!option || option.url || !target || !props.active()) return undefined;
    const source = props.primaryCues();
    return source?.length ? { option, source, target, start: translationWindow() } : undefined;
  });
  const translation = resource(translationRequest, async ({ option, source, target, start }, { signal: abort }) => {
    const end = start + WINDOW_SECONDS + LOOKAHEAD_SECONDS;
    const cues = await translateCues(source.filter((cue) => cue.end > start && cue.start < end), target, abort);
    return { option, source, cues };
  });
  const current = () => selection()?.url ? platformTrack : translation;
  const failed = () => selection() !== null && current().state() === "errored";
  return {
    options,
    selected: () => selection()?.language,
    select: (option: SecondaryCaption | null) => selection.set(option),
    cues: () => {
      const option = selection();
      if (!option) return EMPTY_CUES;
      if (option.url) {
        const loaded = platformTrack();
        return platformTrack.state() === "ready" && loaded?.url === option.url ? loaded.cues : EMPTY_CUES;
      }
      const request = translationRequest();
      const loaded = translation();
      return request && loaded?.option === option && loaded.source === request.source ? loaded.cues : EMPTY_CUES;
    },
    failed,
    notice: () => {
      const option = selection();
      if (!option) return "";
      const state = current().state();
      if (state === "errored") return option.url ? "无法加载副字幕" : "无法翻译副字幕";
      if (state === "pending" || state === "refreshing") return option.url ? "正在加载副字幕" : "正在翻译副字幕";
      return "";
    },
    retry: () => { if (failed()) void current().refetch(); },
  };
}
