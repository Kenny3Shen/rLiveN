import { cleanup, signal, Text, View } from "nsh";
import type { LiveCaptionPreferences } from "rlive-native";
import { Button, IconButton, LoadingIndicator } from "../ui";
import { MediaSelect } from "../ui/MediaSelect";
import { TooltipHint } from "../ui/Tooltip";
import { TRANSLATION_LANGUAGE_OPTIONS, TRANSLATION_SOURCE_LANGUAGE_OPTIONS } from "./captionTranslationLanguages";
import { openLiveCaptionWindow } from "./LiveCaptionWindow";
import type { LiveCaptionPhase, LiveCaptionSession } from "./liveCaptionSession";

export function LiveCaptionOverlay(props: {
  session: LiveCaptionSession;
  phase: () => LiveCaptionPhase;
  text: () => string | null;
  message: () => string | null;
  speakerId: () => number | null;
  fontSize: () => number;
  retryDisabled?: () => boolean;
  onRetry: () => void;
  onClose: () => void;
  onFontSizeChange: (value: number) => Promise<void>;
  onInteractionChange?: (active: boolean) => void;
}) {
  const error = signal<string | null>(null);
  const saving = signal(false);
  const translationOnly = signal(false);
  const preferences = () => props.session.preferences();
  const translationEnabled = () => preferences()?.translationEnabled ?? false;
  const translation = () => translationEnabled() ? props.session.translation()?.trim() || null : null;
  const showOriginal = () => props.phase() !== "listening" || !translationEnabled() || !translationOnly() || !translation() || !!props.session.translationMessage();
  const controlsDisabled = () => !preferences() || props.session.preferencesSaving() || saving();
  const selectOpen = new Set<string>();
  let hovered = false;
  let focused = false;
  let disposed = false;
  function reportInteraction() {
    props.onInteractionChange?.(!disposed && (hovered || focused || selectOpen.size > 0));
  }
  function reportSelectOpen(name: string, open: boolean) {
    if (open) selectOpen.add(name);
    else selectOpen.delete(name);
    reportInteraction();
  }
  cleanup(() => { disposed = true; props.onInteractionChange?.(false); });
  const caption = () => {
    const text = props.text()?.trim();
    if (!text) return null;
    const speaker = props.speakerId();
    return speaker !== null && !text.startsWith(`说话人 ${speaker}：`) && !text.startsWith(`说话人 ${speaker}:`)
      ? `说话人 ${speaker}：${text}` : text;
  };

  function savePreferences(patch: Partial<LiveCaptionPreferences>) {
    if (controlsDisabled()) return;
    error.set(null);
    void props.session.setPreferences(patch).catch(() => undefined);
  }

  async function adjustFontSize(delta: number) {
    if (saving() || props.session.preferencesSaving()) return;
    error.set(null);
    saving.set(true);
    try {
      await props.onFontSizeChange(Math.min(48, Math.max(12, props.fontSize() + delta)));
    } catch {
      error.set("字幕字号保存失败，请重试。");
    } finally {
      saving.set(false);
    }
  }

  async function toggleTranslation() {
    if (controlsDisabled()) return;
    error.set(null);
    const next = !translationEnabled();
    try {
      await props.session.setPreferences({ translationEnabled: next });
    } catch {
      error.set("字幕翻译设置保存失败，请重试。");
    }
  }

  return (
    <View testID="live-caption-overlay" accessibilityLabel="语音字幕"
      class="absolute inset-x-0 top-4 z-10 min-h-0 items-center justify-end px-4" style={{ bottom: 76, pointerEvents: "box-none" }}>
      <View class="min-h-0 w-full max-w-[860px] max-h-full overflow-hidden rounded-md border border-media-controls-foreground/10 bg-media-stage/80 shadow-lg" style={{ pointerEvents: "box-none" }}>
        <View testID="live-caption-toolbar" class="shrink-0 flex-row flex-wrap items-center gap-2 border-b border-media-controls-foreground/10 px-2 py-2" style={{ pointerEvents: "auto" }}
          onMouseEnter={() => { hovered = true; reportInteraction(); }} onMouseLeave={() => { hovered = false; reportInteraction(); }}
          onFocusIn={() => { focused = true; reportInteraction(); }} onFocusOut={() => { focused = false; reportInteraction(); }}>
          <View class="shrink-0 flex-row items-center gap-2">
            <Text class="text-sm text-media-controls-foreground/70">源语言</Text>
            <MediaSelect label="源语言" testID="live-caption-translation-from"
              items={TRANSLATION_SOURCE_LANGUAGE_OPTIONS} value={preferences()?.translationFrom ?? "auto"}
              disabled={controlsDisabled()} onChange={(value) => savePreferences({ translationFrom: value })}
              onOpenChange={(open) => reportSelectOpen("from", open)} />
          </View>
          <View class="shrink-0 flex-row items-center gap-2">
            <Text class="text-sm text-media-controls-foreground/70">目标语言</Text>
            <MediaSelect label="目标语言" testID="live-caption-translation-to"
              items={TRANSLATION_LANGUAGE_OPTIONS} value={preferences()?.translationTo ?? "zh-CN"}
              disabled={controlsDisabled()} onChange={(value) => savePreferences({ translationTo: value })}
              onOpenChange={(open) => reportSelectOpen("to", open)} />
          </View>
          <Button label="仅翻译" accessibilityLabel="仅翻译" variant="media" size="compact" selected={translationEnabled() && translationOnly()}
            disabled={!translationEnabled()} class="selected:bg-media-control-hover selected:ring-1 selected:ring-media-controls-foreground/30"
            testID="live-caption-translation-only" onPress={() => translationOnly.update((value) => !value)} />
          <View accessibilityLabel="字幕字号" class="shrink-0 flex-row items-center gap-1">
            <Text class="px-1 text-sm text-media-controls-foreground/70">字号</Text>
            <IconButton icon="minus" label="减小字幕字号" size="mediaCompact" disabled={saving() || props.session.preferencesSaving() || props.fontSize() <= 12} onPress={() => void adjustFontSize(-2)} />
            <Text class="w-10 text-center text-sm tabular-nums text-media-controls-foreground">{props.fontSize()}px</Text>
            <IconButton icon="plus" label="增大字幕字号" size="mediaCompact" disabled={saving() || props.session.preferencesSaving() || props.fontSize() >= 48} onPress={() => void adjustFontSize(2)} />
          </View>
          <Button label="区分说话人" accessibilityLabel="区分说话人" variant="media" size="compact" selected={preferences()?.speakerEnabled ?? false}
            disabled={controlsDisabled()} class="selected:bg-media-control-hover selected:ring-1 selected:ring-media-controls-foreground/30"
            testID="live-caption-speaker" onPress={() => savePreferences({ speakerEnabled: !preferences()?.speakerEnabled })} />
          <Button label="开启翻译" accessibilityLabel="开启翻译" variant="media" size="compact" selected={translationEnabled()}
            disabled={controlsDisabled()} class="selected:bg-media-control-hover selected:ring-1 selected:ring-media-controls-foreground/30"
            accessibilityHint="开启后仅将定稿文本发送至 Google 翻译"
            tooltip={<TooltipHint label="开启后仅将定稿文本发送至 Google 翻译，不发送音频或临时文字。" placement="top" />}
            testID="live-caption-translation-toggle" onPress={() => void toggleTranslation()} />
          <IconButton icon="app-window" label="在独立窗口显示字幕" size="mediaCompact" onPress={() => {
            error.set(null);
            try { openLiveCaptionWindow(); }
            catch { error.set("字幕窗口打开失败，请重试。"); }
          }} />
          <IconButton icon="x" label="关闭字幕" size="mediaCompact" onPress={props.onClose} />
        </View>
        <If when={error() ?? props.session.preferenceError()}>
          {(message) => <Text role="alert" class="shrink-0 px-3 py-1 text-sm text-media-controls-foreground" style={{ pointerEvents: "none" }}>{message()}</Text>}
        </If>
        <If when={translationEnabled()}>
          <Text class="shrink-0 px-3 py-1 text-sm text-media-controls-foreground/70" style={{ pointerEvents: "none" }}>仅将定稿文本发送至 Google 翻译</Text>
        </If>
        <If when={translationEnabled() && props.session.translationMessage()}>
          {(message) => <Text testID="live-caption-translation-error" role="alert" class="shrink-0 px-3 py-1 text-sm text-media-controls-foreground" style={{ pointerEvents: "none" }}>{message()}</Text>}
        </If>
        <If when={showOriginal()}>
        <View class="min-h-0 shrink justify-end overflow-hidden px-3 py-1.5" style={{ height: props.fontSize() * 1.625 * 3 + 14, pointerEvents: "box-none" }}>
          <If when={props.phase() === "preparing"}>
            <View testID="live-caption-preparing" class="flex-row items-center gap-2" style={{ pointerEvents: "none" }}>
              <LoadingIndicator label="正在准备语音字幕" tone="media" />
              <Text accessibilityLiveRegion="polite" class="flex-1 text-sm text-media-controls-foreground">{props.message() ?? "正在准备语音字幕"}</Text>
            </View>
          </If>
          <If when={props.phase() === "failed"}>
            <View testID="live-caption-error" class="flex-row items-center gap-3" style={{ pointerEvents: "box-none" }}>
              <Text role="alert" class="min-w-0 flex-1 text-sm text-media-controls-foreground">{props.message() ?? "语音字幕启动失败，请重试。"}</Text>
              <View style={{ pointerEvents: "auto" }}><Button label="重试" size="sm" accessibilityLabel="重试语音字幕" testID="live-caption-retry" disabled={props.retryDisabled?.() ?? false} onPress={props.onRetry} /></View>
            </View>
          </If>
          <If when={props.phase() === "listening" && caption()}>
            {(text) => <Text testID="live-caption-text" accessibilityLiveRegion="polite" class="w-full font-medium text-media-controls-foreground"
              style={{ fontSize: props.fontSize(), lineHeight: props.fontSize() * 1.625, numberOfLines: 3, textAlign: "center", pointerEvents: "none" }}>{text()}</Text>}
          </If>
        </View>
        </If>
        <If when={translationEnabled()}>
          <View class="min-h-0 shrink justify-end overflow-hidden px-3 py-1.5" style={{ height: props.fontSize() * 1.625 * 3 + 14, pointerEvents: "none" }}>
            <If when={props.phase() === "listening" && translation()}>
              {(text) => <Text testID="live-caption-translation" accessibilityLabel="字幕译文" accessibilityLiveRegion="polite" class="w-full font-medium text-media-controls-foreground/80"
                style={{ fontSize: props.fontSize(), lineHeight: props.fontSize() * 1.625, numberOfLines: 3, textAlign: "center" }}>{text()}</Text>}
            </If>
          </View>
        </If>
      </View>
    </View>
  );
}
