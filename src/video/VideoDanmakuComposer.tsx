import { cleanup, resource, signal, View, Text } from "nsh";
import { Input } from "nsh/base";
import { LiveDanmakuSend, Video } from "rlive-native";
import type { PlaybackClock } from "../player/SeekablePlayer";
import { Button, Icon } from "../ui";
import { videoErrorText } from "./videoFeed";

type DanmakuPlayback = {
  aid: string;
  cid: number;
  clock: () => PlaybackClock;
  onSent: (seconds: number) => void;
};

export function VideoDanmakuComposer(props: { playback?: DanmakuPlayback | null }) {
  const status = resource(() => Boolean(props.playback), () => LiveDanmakuSend.status("bilibili"));
  const draft = signal("");
  const sending = signal(false);
  const feedback = signal<{ text: string; failed: boolean } | null>(null);
  const canEdit = () => status()?.available === true && props.playback?.clock().advanced === true;
  const canSend = () => canEdit() && !props.playback?.clock().seeking && !sending() && Boolean(draft().trim());
  function placeholder() {
    if (props.playback === null) return "当前视频无法发送弹幕";
    if (!props.playback) return "起播后可发送弹幕";
    if (status.loading()) return "正在检查登录";
    if (status.state() === "errored") return "无法读取登录状态";
    if (!status()?.available) return "登录 B 站后发送弹幕";
    return canEdit() ? "输入弹幕…" : "起播后可发送弹幕";
  }
  let disposed = false;
  cleanup(() => { disposed = true; });

  async function submit(text = draft()) {
    const message = text.trim();
    const playback = props.playback;
    if (!playback || !canSend() || !message) return;
    const seconds = playback.clock().position;
    sending.set(true);
    feedback.set(null);
    try {
      await Video.sendDanmaku(playback.aid, playback.cid, Math.round(seconds * 1000), message);
      if (disposed) return;
      draft.set("");
      feedback.set({ text: "平台已接受弹幕。", failed: false });
      playback.onSent(seconds);
    } catch (error) {
      if (!disposed) feedback.set({ text: videoErrorText(error, "弹幕发送失败，请稍后重试。"), failed: true });
    } finally {
      if (!disposed) sending.set(false);
    }
  }

  return (
    <View class="relative h-[32.4px] w-full min-w-0" testID="video-danmaku-composer">
      <View class="size-full min-w-0 flex-row items-center gap-0.5 rounded-lg border border-media-controls-foreground/25 bg-media-stage/30 px-1 focus-within:ring-2 focus-within:ring-ring">
        <Input testID="video-danmaku-input" accessibilityLabel="B 站视频弹幕内容" accessibilityHint="按 Enter 发送" accessibilityDescription={canEdit() ? undefined : placeholder()}
          value={draft()} placeholder={placeholder()} disabled={!canEdit()} readonly={sending()}
          maxLength={20} autoComplete="off" autoCorrect={false} submitBehavior="submit" returnKeyType="send"
          class="h-full min-w-0 flex-1 bg-transparent px-1.5 text-sm text-media-controls-foreground placeholder:text-media-controls-foreground/60 focus-visible:outline-none"
          onChange={({ value }) => { draft.set(value); feedback.set(null); }} onSubmit={({ text }) => void submit(text)} />
        <If when={status.state() === "errored"} else={
          <Button variant="media" size="mediaCompact" accessibilityLabel="发送视频弹幕" disabled={!canSend()} loading={sending()} onPress={() => void submit()}>
            <Icon name="send-horizontal" size={16} tone="media" />
          </Button>
        }>
          <Button variant="media" size="mediaCompact" accessibilityLabel="重试读取 B 站登录状态" onPress={() => void status.refetch()}>
            <Icon name="refresh-cw" size={16} tone="media" />
          </Button>
        </If>
      </View>
      <If when={feedback()}>
        {(message) => <View class="absolute inset-x-0 bottom-full mb-9 rounded-md bg-media-stage/90 px-2 py-1" style={{ pointerEvents: "none" }}>
          <Text accessibilityLiveRegion={message().failed ? "assertive" : "polite"} class="text-xs leading-5 text-media-controls-foreground">{message().text}</Text>
        </View>}
      </If>
    </View>
  );
}
