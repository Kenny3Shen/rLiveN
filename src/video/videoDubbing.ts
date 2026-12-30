import { cleanup, computed, effect, resource, signal, untracked, type Accessor } from "nsh";
import { Video, VideoDubbing } from "rlive-native";
import type { PlaybackClock } from "../player/SeekablePlayer";
import { dubbingPreferences, loadDubbingPreferences } from "../settings/videoDubbingPreferences";
import { languageName, readCaptionCues } from "./videoCaptions";

const codes = ["off", "zh", "en", "ja", "ko", "de", "fr", "ru", "pt", "es", "it"] as const;
export type DubbingLanguage = typeof codes[number];
export const dubbingLanguages = codes.map((value) => ({
  value, title: value === "off" ? "关闭配音" : languageName(value),
}));
export type DubbingStatus = { speaking: boolean; message: string; failed: boolean };
type SubtitleTrack = { lan: string; label: string; url: string };

function errorText(error: unknown, fallback: string) {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return text.trim() || fallback;
}

/** 独立于显示字幕，在原样播放器旁管理翻译、合成与输出增益。 */
export function createVideoDubbing(options: {
  tracks: () => readonly SubtitleTrack[];
  active: Accessor<boolean>;
  clock: Accessor<PlaybackClock>;
  volume: Accessor<number>;
  playbackSession: Accessor<string>;
  position: () => number;
}) {
  const language = signal<DubbingLanguage>("off");
  const status = signal<DubbingStatus>({ speaking: false, message: "", failed: false });
  const gain = signal(1);
  let session: string | null = null;

  const source = resource(() => {
    const target = language();
    if (target === "off") return undefined;
    return { target, tracks: options.tracks().map(({ lan, label, url }) => ({ lan, label, url })) };
  }, async ({ target, tracks }) => {
    const selected = await VideoDubbing.selectTrack(target, tracks);
    if (!selected) throw new Error("当前视频没有可用于配音的字幕。");
    await loadDubbingPreferences();
    const cues = readCaptionCues(await Video.subtitle(selected.url));
    if (!cues.length) throw new Error("所选字幕为空或格式不受支持。");
    return { target, source: selected.source, cues };
  });

  const synthesis = computed(() => {
    const data = source.state() === "ready" ? source() : undefined;
    const preferences = dubbingPreferences();
    if (!data || !preferences) return null;
    if (data.source !== data.target && !preferences.autoTranslate) return null;
    const voice = preferences.voiceClone ? "custom" : preferences.voice;
    return {
      voice,
      model: preferences.model,
      provider: preferences.provider,
      playbackSession: voice === "custom" ? options.playbackSession() : "",
    };
  }, {
    equals: (previous, next) => previous?.voice === next?.voice
      && previous?.model === next?.model
      && previous?.provider === next?.provider
      && previous?.playbackSession === next?.playbackSession,
  });

  function publish(next: DubbingStatus) {
    const previous = untracked(() => status());
    if (previous.speaking !== next.speaking || previous.message !== next.message || previous.failed !== next.failed) status.set(next);
  }

  function update(running?: boolean) {
    if (!session || language() === "off") return;
    const current = options.clock();
    const playing = running ?? (options.active() && current.running && current.advanced && !current.seeking);
    const preferences = dubbingPreferences();
    if (!preferences) return;
    const volume = options.volume() * (preferences.volume / 100);
    const result = VideoDubbing.update(session, current.position, playing, current.rate, volume);
    publish(result);
    if (result.speaking && playing) gain.set(preferences.originalVolume / 100);
  }

  effect(() => {
    const target = language();
    const state = source.state();
    const ready = state === "ready";
    const data = ready ? source() : undefined;
    const config = synthesis();
    untracked(() => {
      if (session !== null) VideoDubbing.dispose(session);
      session = null;
      gain.set(1);
      if (target === "off") {
        publish({ speaking: false, message: "", failed: false });
      } else if (state === "errored") {
        publish({ speaking: false, message: errorText(source.error(), "无法准备配音字幕。"), failed: true });
      } else if (!ready || !data) {
        publish({ speaking: false, message: "正在准备配音字幕", failed: false });
      } else if (!config) {
        publish({ speaking: false, message: "没有目标语言字幕，请在设置中开启自动翻译字幕。", failed: true });
      } else if (config.voice === "custom" && !config.playbackSession) {
        publish({ speaking: false, message: "正在准备视频原声", failed: false });
      } else {
        try {
          session = VideoDubbing.create(
            data.target,
            data.source,
            data.cues,
            config.voice,
            config.model,
            config.provider,
            config.playbackSession,
            options.position(),
          );
          update();
        } catch (error) {
          publish({ speaking: false, message: errorText(error, "无法启动 AI 配音。"), failed: true });
        }
      }
    });
  });

  effect(() => {
    const active = options.active();
    const target = language();
    const ready = source.state() === "ready";
    const config = synthesis();
    if (!active || target === "off" || !ready || !source() || !config || (config.voice === "custom" && !config.playbackSession)) {
      untracked(() => {
        update(false);
        gain.set(1);
      });
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      untracked(() => {
        update();
        const current = gain();
        if (!status().speaking && current < 1) gain.set(Math.min(1, current + 0.2));
      });
      if (!stopped) timer = setTimeout(tick, 100);
    };
    timer = setTimeout(tick, 100);
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      untracked(() => {
        update(false);
        gain.set(1);
      });
    };
  });

  cleanup(() => {
    if (session !== null) VideoDubbing.dispose(session);
    session = null;
  });

  return {
    language,
    select: (value: string) => {
      const next = codes.find((code) => code === value);
      if (next) language.set(next);
    },
    status,
    gain,
    update,
    notice: () => {
      if (language() === "off") return "";
      return status().message || (source.state() === "pending" || source.state() === "refreshing" ? "正在准备配音字幕" : "");
    },
  };
}
