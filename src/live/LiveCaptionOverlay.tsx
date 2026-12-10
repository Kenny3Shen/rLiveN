import { Text, View } from "nsh";
import { Button, Icon } from "../ui";
import type { LiveCaptionPhase } from "./liveCaptionSession";

function captionText(text: string | null, speakerId: number | null): string | null {
  const value = text?.trim();
  if (!value) return null;
  if (
    speakerId !== null &&
    !value.startsWith(`说话人 ${speakerId}：`) &&
    !value.startsWith(`说话人 ${speakerId}:`)
  ) {
    return `说话人 ${speakerId}：${value}`;
  }
  return value;
}

export function LiveCaptionOverlay(props: {
  phase: () => LiveCaptionPhase;
  text: () => string | null;
  message: () => string | null;
  speakerId: () => number | null;
  fontSize: () => number;
  retryDisabled?: () => boolean;
  onRetry: () => void;
}) {
  const failure = () => props.phase() === "failed";
  const preparing = () => props.phase() === "preparing";
  const caption = () => captionText(props.text(), props.speakerId());
  const visible = () =>
    failure() || preparing() || (props.phase() === "listening" && caption() !== null);
  const preparingMessage = () => props.message()?.trim() || "正在准备语音字幕";
  const failureMessage = () => props.message()?.trim() || "语音字幕启动失败，请重试。";

  return (
    <If when={visible()}>
      <View
        testID="live-caption-overlay"
        accessibilityLabel="语音字幕"
        class="absolute inset-x-0 z-10 items-center px-6"
        style={{ bottom: 76, pointerEvents: failure() ? "box-none" : "none" }}
      >
        <If when={failure()}>
          <View
            testID="live-caption-error"
            class="w-full max-w-[680px] flex-row items-center gap-3 rounded-xl border border-destructive/40 bg-media-popover px-4 py-3 shadow-lg"
            style={{ pointerEvents: "box-none" }}
          >
            <Icon name="circle-alert" size={20} tone="destructive" />
            <View class="min-w-0 flex-1 gap-1">
              <Text
                role="alert"
                accessibilityLiveRegion="polite"
                class="text-sm font-semibold leading-5 text-media-controls-foreground"
              >
                语音字幕不可用
              </Text>
              <Text class="text-sm leading-5 text-media-controls-foreground/80">
                {failureMessage()}
              </Text>
            </View>
            <View style={{ pointerEvents: "auto" }}>
              <Button
                label="重试"
                size="sm"
                accessibilityLabel="重试语音字幕"
                disabled={props.retryDisabled?.() ?? false}
                testID="live-caption-retry"
                onPress={props.onRetry}
              />
            </View>
          </View>
        </If>

        <If when={preparing()}>
          <View
            testID="live-caption-preparing"
            accessibilityLiveRegion="polite"
            class="w-full max-w-[680px] flex-row items-center gap-2.5 rounded-xl bg-media-popover px-4 py-2.5 shadow-lg"
          >
            <View class="size-4 animate-spin rounded-full border-2 border-media-controls-foreground/70 border-t-transparent motion-reduce:animate-none" />
            <Text class="min-w-0 flex-1 text-sm font-medium text-media-controls-foreground">
              {preparingMessage()}
            </Text>
          </View>
        </If>

        <If when={!failure() && !preparing() && caption()}>
          {(line) => (
            <View class="w-full max-w-[860px] rounded-xl border border-media-controls-foreground/10 bg-media-stage/80 px-4 py-2.5 shadow-lg">
              <Text
                testID="live-caption-text"
                style={{
                  fontSize: props.fontSize(),
                  fontWeight: 600,
                  lineHeight: props.fontSize() * 1.45,
                  numberOfLines: 3,
                  textAlign: "center",
                  textShadow: [{ x: 0, y: 1, blur: 3, color: "rgb(0 0 0 / 0.9)" }],
                }}
                class="w-full text-media-controls-foreground"
              >
                {line()}
              </Text>
            </View>
          )}
        </If>
      </View>
    </If>
  );
}
