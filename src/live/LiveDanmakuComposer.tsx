import { batch, cleanup, effect, signal, Text, View } from "nsh";
import type { InputRef } from "nsh/types";
import { Input } from "nsh/base";
import { Button } from "../ui";
import { errorMessage, LIVE_SITE_LABELS } from "./liveModel";
import {
  LiveDanmakuPicker,
  type LiveDanmakuPickerApi,
} from "./LiveDanmakuPicker";
import type { LiveDanmakuSendSession } from "./liveDanmakuSendSession";
import type { LiveSiteId } from "./types";

export type { LiveDanmakuPickerApi } from "./LiveDanmakuPicker";

type Feedback = {
  kind: "success" | "error";
  text: string;
};

function truncateContent(value: string, maxLength: number): string {
  if (maxLength <= 0) return "";
  const characters = Array.from(value);
  if (characters.length <= maxLength) return value;
  return characters.slice(0, maxLength).join("");
}

/**
 * 播放器底栏中央的单条普通弹幕输入。
 *
 * 发送状态由房间级 `LiveDanmakuSendSession` 持有；组件只管理草稿、反馈和
 * 快捷填充。发送成功后清空草稿，失败保留原文；切换平台或房间会清空草稿，
 * 并忽略旧目标的迟到结果。
 */
export function LiveDanmakuComposer(props: {
  session: LiveDanmakuSendSession;
  siteId: () => LiveSiteId;
  roomKey: () => string;
  picker?: LiveDanmakuPickerApi;
  onPickerOpenChange?: (open: boolean) => void;
  onFocusChange?: (focused: boolean) => void;
  onActivity?: () => void;
  class?: string;
}) {
  const draft = signal("");
  const feedback = signal<Feedback | null>(null);
  const focused = signal(false);
  const submitting = signal(false);

  let disposed = false;
  let currentRoomKey: string | null = null;
  let inputRef: InputRef | null = null;

  function canEdit(): boolean {
    return props.session.supported() && props.session.ready();
  }

  function canSubmit(): boolean {
    return (
      canEdit()
      && !props.session.busy()
      && draft().trim().length > 0
    );
  }

  function feedbackText(): string | null {
    const result = feedback();
    if (result) return result.text;
    if (props.session.busy()) return "正在发送…";
    if (props.session.ready()) return null;
    return props.session.availabilityMessage();
  }

  function inputPlaceholder(): string {
    if (props.session.busy()) return "正在发送…";
    if (props.session.ready()) return "输入弹幕…";
    const message = props.session.availabilityMessage();
    if (
      message === "正在读取直播间资料…"
      || message === "正在检查登录状态…"
      || message === "主播尚未开播，暂不能发送弹幕。"
    ) {
      return message;
    }
    return "暂不可发送";
  }

  const siteLabel = () => LIVE_SITE_LABELS[props.siteId()];
  const feedbackKind = () => feedback()?.kind ?? null;

  effect(() => {
    const key = `${props.siteId()}\u0000${props.roomKey()}`;
    if (key === currentRoomKey) return;
    currentRoomKey = key;
    batch(() => {
      draft.set("");
      feedback.set(null);
      focused.set(false);
    });
  });

  effect(() => {
    props.onFocusChange?.(focused() || submitting());
  });

  cleanup(() => {
    disposed = true;
    props.onFocusChange?.(false);
    props.onPickerOpenChange?.(false);
  });

  function selectStoredMessage(content: string) {
    const next = truncateContent(content, props.session.maxLength());
    batch(() => {
      draft.set(next);
      feedback.set(null);
    });
    setTimeout(() => {
      if (disposed) return;
      inputRef?.focus();
      inputRef?.setSelection(next.length, next.length);
    }, 0);
  }

  async function submit(messageOverride?: string) {
    if (!canSubmit()) return;

    const siteId = props.siteId();
    const roomKey = props.roomKey();
    const revision = props.session.revision();
    const message = (messageOverride ?? draft()).trim();
    if (message.length === 0) return;

    submitting.set(true);
    feedback.set(null);
    props.onActivity?.();
    try {
      await props.session.send(message);
      if (
        disposed
        || props.session.revision() !== revision
        || props.siteId() !== siteId
        || props.roomKey() !== roomKey
      ) {
        return;
      }
      draft.set("");
      feedback.set({ kind: "success", text: "平台已接受弹幕。" });
    } catch (error) {
      if (
        disposed
        || props.session.revision() !== revision
        || props.siteId() !== siteId
        || props.roomKey() !== roomKey
      ) {
        return;
      }
      feedback.set({
        kind: "error",
        text: `发送失败：${errorMessage(error, "暂时无法发送，请稍后重试。")}`,
      });
    } finally {
      if (!disposed) submitting.set(false);
    }
  }

  return (
    <View
      testID="live-danmaku-composer"
      class={`min-w-0 flex-col gap-1 ${props.class ?? ""}`}
      onFocusIn={() => {
        focused.set(true);
        props.onActivity?.();
      }}
      onFocusOut={() => focused.set(false)}
    >
      <View
        class={`h-[32.4px] min-w-0 flex-row items-center rounded-[9.6px] border bg-media-stage/55 pl-1 pr-1 focus-within:ring-2 focus-within:ring-ring ${
          feedbackKind() === "error"
            ? "border-destructive/70"
            : "border-media-controls-foreground/20"
        }`}
      >
        <If when={props.picker}>
          {(picker) => (
            <LiveDanmakuPicker
              siteId={props.siteId}
              roomKey={props.roomKey}
              disabled={!canEdit()}
              draft={() => draft()}
              picker={picker()}
              onSelect={selectStoredMessage}
              onOpenChange={(open) => {
                if (open) props.onActivity?.();
                props.onPickerOpenChange?.(open);
              }}
            />
          )}
        </If>
        <Input
          ref={(node) => {
            inputRef = node;
          }}
          testID="live-danmaku-send-input"
          accessibilityLabel={`${siteLabel()}弹幕内容`}
          accessibilityHint="按 Enter 发送单条普通弹幕"
          accessibilityDescription={feedbackText() ?? undefined}
          accessibilityState={{ disabled: !canEdit() }}
          value={draft()}
          placeholder={inputPlaceholder()}
          disabled={!canEdit()}
          readonly={props.session.busy()}
          maxLength={props.session.maxLength()}
          returnKeyType="send"
          submitBehavior="submit"
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect={false}
          onChange={({ value }) => {
            draft.set(value);
            feedback.set(null);
          }}
          onSubmit={({ text }) => void submit(text)}
          class="h-full min-w-0 flex-1 bg-transparent pl-2 text-sm text-media-controls-foreground placeholder:text-media-controls-foreground/60 focus-visible:outline-none disabled:opacity-60"
        />
        <Button
          testID="live-danmaku-send-submit"
          label={props.session.busy() ? "发送中" : "发送"}
          variant="media"
          size="sm"
          loading={props.session.busy()}
          disabled={!canSubmit()}
          accessibilityLabel={
            props.session.busy() ? "正在发送弹幕" : `发送${siteLabel()}弹幕`
          }
          accessibilityHint={
            feedbackText() ?? "发送当前输入的单条普通弹幕"
          }
          class="ml-1 h-7 rounded-[9.6px] border border-media-controls-foreground/15 bg-media-controls-foreground/12 px-2.5 hover:bg-media-controls-foreground/20 active:bg-media-controls-foreground/25 disabled:opacity-45"
          onPress={() => void submit()}
        />
      </View>
      <Text
        testID="live-danmaku-send-feedback"
        role={feedbackKind() === "error" ? "alert" : undefined}
        accessibilityLiveRegion="polite"
        class={`min-h-4 w-full truncate text-[12.8px] leading-4 ${
          feedbackKind() === "error"
            ? "text-destructive"
            : feedbackKind() === "success"
              ? "text-media-controls-foreground"
              : "text-media-controls-foreground/75"
        }`}
      >
        {feedbackText() ?? ""}
      </Text>
    </View>
  );
}
