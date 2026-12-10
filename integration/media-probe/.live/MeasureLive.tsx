import { host, mount, signal, Text, Video, View } from "nsh";
import { Window } from "nsh/desktop";

function numberText(value: number | null): string {
  return value !== null && Number.isFinite(value) ? value.toFixed(3) : "null";
}

const openedAt = Date.now();

function MeasureLive() {
  const url = typeof host.params.url === "string" ? host.params.url : "";
  const paused = signal(!url);
  const buffering = signal(false);
  const ended = signal(false);
  const duration = signal<number | null>(null);
  const media = signal(0);
  const seq = signal(0);
  const eventAt = signal(0);
  const firstEventAt = signal(0);
  const firstMedia = signal(0);
  const error = signal(url ? "" : "缺少 url 参数");

  const status = () => {
    if (error()) return "播放失败";
    if (ended()) return "已结束";
    if (buffering()) return "缓冲中";
    if (media() > 0) return "播放中";
    return duration() === null ? "正在打开" : "等待首进度";
  };

  const probe = () =>
    [
      "RLIVE",
      `seq=${seq()}`,
      `media=${numberText(media())}`,
      `duration=${numberText(duration())}`,
      `eventAt=${eventAt()}`,
      `firstEventAt=${firstEventAt()}`,
      `firstMedia=${numberText(firstMedia())}`,
      `openedAt=${openedAt}`,
      `status=${status()}`,
      `buffering=${buffering() ? 1 : 0}`,
      `ended=${ended() ? 1 : 0}`,
      `error=${encodeURIComponent(error())}`,
    ].join(" ");

  return (
    <View class="flex-1 gap-3 bg-background p-4">
      <View class="flex-row items-center justify-between gap-3">
        <Text role="header" class="text-xl font-semibold text-foreground">
          NSH Windows 直播观测
        </Text>
        <Text testID="status" class="text-sm text-muted-foreground">
          {status()}
        </Text>
      </View>
      <Text testID="probe" class="font-mono text-sm text-foreground">
        {probe()}
      </Text>
      <View class="flex-row gap-4">
        <Text class="font-mono text-sm text-foreground">媒体 {numberText(media())} 秒</Text>
        <Text class="font-mono text-sm text-muted-foreground">进度事件 {seq()}</Text>
        <Text class="font-mono text-sm text-muted-foreground">事件时刻 {eventAt()}</Text>
      </View>
      <If when={error()}>
        <Text testID="error" class="text-sm text-destructive">
          {error()}
        </Text>
      </If>
      <View class="min-h-0 flex-1 overflow-hidden rounded-lg bg-stage">
        <Video
          testID="native-video"
          src={url}
          paused={paused()}
          volume={0.2}
          progressUpdateInterval={100}
          class="h-full w-full object-contain"
          onLoad={({ duration: value }) => duration.set(Number.isFinite(value) ? value : null)}
          onProgress={({ currentTime, duration: value }) => {
            if (!Number.isFinite(currentTime)) return;
            if (Number.isFinite(value)) duration.set(value);
            if (firstEventAt() === 0 && currentTime > 0) {
              firstEventAt.set(Date.now());
              firstMedia.set(currentTime);
            }
            media.set(currentTime);
            eventAt.set(Date.now());
            seq.update((count) => count + 1);
          }}
          onBuffer={({ isBuffering }) => buffering.set(isBuffering)}
          onEnd={() => ended.set(true)}
          onError={({ message, code }) => {
            const detail = `${code ? `${code}: ` : ""}${message || "未知播放错误"}`;
            error.set(url ? detail.split(url).join("<url>") : detail);
            paused.set(true);
          }}
        />
      </View>
    </View>
  );
}

mount(() => <Window id="main">{MeasureLive}</Window>);
