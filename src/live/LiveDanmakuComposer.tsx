import { batch, cleanup, computed, effect, linkedSignal, signal, Text, untracked, View } from "nsh";
import type { InputRef } from "nsh/types";
import { Input } from "nsh/base";
import { Button, SwapIcon, TooltipHint } from "../ui";
import { spinMotion } from "../ui/motion";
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
}) {
  const targetKey = computed(() => `${props.siteId()}\u0000${props.roomKey()}`);
  const draft = linkedSignal(() => {
    targetKey();
    return "";
  });
  const feedback = linkedSignal<Feedback | null>(() => {
    targetKey();
    return null;
  });
  const focused = linkedSignal(() => {
    targetKey();
    return false;
  });
  const submitting = signal(false);

  let disposed = false;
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

  const unavailableReason = () => canEdit() || props.session.availabilityPending()
    ? undefined
    : props.session.availabilityMessage();
  const siteLabel = () => LIVE_SITE_LABELS[props.siteId()];
  const feedbackKind = () => feedback()?.kind ?? null;
  const inputStatus = () => unavailableReason() ?? feedback()?.text;

  effect(() => {
    const active = focused() || submitting();
    untracked(() => props.onFocusChange?.(active));
  });

  cleanup(() => {
    disposed = true;
    props.onFocusChange?.(false);
    props.onPickerOpenChange?.(false);
  });

  function selectStoredMessage(content: string) {
    if (!canEdit() || props.session.busy()) return;
    const next = truncateContent(content, props.session.maxLength());
    batch(() => {
      draft.set(next);
      feedback.set(null);
    });
    const key = targetKey();
    setTimeout(() => {
      if (disposed || key !== targetKey()) return;
      inputRef?.focus();
      inputRef?.setSelection(next.length, next.length);
    }, 0);
  }

  function insertEmoji(content: string) {
    if (!canEdit() || props.session.busy()) return;
    inputRef?.focus();
    inputRef?.insertText(content);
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
      class="relative h-[32.4px] w-full min-w-0"
      onFocusIn={() => {
        focused.set(true);
        props.onActivity?.();
      }}
      onFocusOut={() => focused.set(false)}
    >
      <View
        class={`size-full min-w-0 flex-row items-center rounded-lg border px-1 focus-within:ring-2 focus-within:ring-ring ${
          canEdit() ? "bg-media-stage/30" : "bg-media-stage/20"
        } ${
          feedbackKind() === "error"
            ? "border-destructive/70"
            : "border-media-controls-foreground/25"
        }`}
      >
        <If when={props.picker}>
          {(picker) => (
            <LiveDanmakuPicker
              siteId={props.siteId}
              roomKey={props.roomKey}
              disabled={!canEdit() || props.session.busy()}
              draft={() => draft()}
              picker={picker()}
              onSelect={selectStoredMessage}
              onSelectEmoji={insertEmoji}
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
          accessibilityDescription={inputStatus()}
          accessibilityLiveRegion="polite"
          accessibilityState={{ disabled: !canEdit() }}
          value={draft()}
          placeholder={inputStatus() ?? "输入弹幕…"}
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
          class="h-full min-w-0 flex-1 bg-transparent px-1.5 text-sm text-media-controls-foreground placeholder:text-media-controls-foreground/60 focus-visible:outline-none"
        />
        <If when={draft().length > 0 ? inputStatus() : undefined}>
          {(status) => (
            <Text
              testID="live-danmaku-send-feedback"
              role={feedbackKind() === "error" ? "alert" : undefined}
              tooltip={<TooltipHint label={status()} />}
              class="min-w-0 shrink truncate px-1 text-xs text-media-controls-foreground"
              style={{ maxWidth: "50%" }}
            >
              {status()}
            </Text>
          )}
        </If>
        <Button
          testID="live-danmaku-send-submit"
          variant="media"
          size="mediaCompact"
          loading={props.session.busy()}
          disabled={!canSubmit()}
          accessibilityLabel={
            props.session.busy() ? "正在发送弹幕" : `发送${siteLabel()}弹幕`
          }
          accessibilityHint={
            unavailableReason() ?? "发送当前输入的单条普通弹幕"
          }
          class={canSubmit() ? "bg-media-controls-foreground hover:bg-media-controls-foreground/90 active:bg-media-controls-foreground/80" : ""}
          onPress={() => void submit()}
        >
          <SwapIcon
            name={props.session.busy() ? "loader-circle" : "send-horizontal"}
            tone={canSubmit() ? "media-inverse" : "media"}
            size={16}
            class={props.session.busy() ? spinMotion : ""}
          />
        </Button>
      </View>
    </View>
  );
}
