import { cleanup, computed, linkedSignal, signal, Text, View } from "nsh";
import { Switch } from "nsh/base";
import { Recording } from "rlive-native";
import { settingsSwitchStyle } from "../settings/SettingsSectionFrame";
import { Button, Icon, mediaIconSize, SwapIcon } from "../ui";
import { MediaPanel } from "../ui/MediaPopup";
import { isMobile } from "../shell/device";
import { type RecordingController, type RecordingTarget, recordingMessage } from "./recordingController";

function sameTarget(current: RecordingTarget | null, target: RecordingTarget) {
  if (current?.kind === "live" && target.kind === "live") {
    return current.room.siteId === target.room.siteId && current.room.roomId === target.room.roomId;
  }
  return current?.kind === "iptv" && target.kind === "iptv" &&
    current.channel.id === target.channel.id && current.channel.url === target.channel.url;
}

export function RecordingButton(props: {
  controller: RecordingController;
  target: RecordingTarget | null;
  testID: string;
  onDialogOpenChange: (open: boolean) => void;
}) {
  const selectionKey = computed(() => {
    const target = props.target;
    if (!target) return "";
    const identity = target.kind === "live"
      ? `live:${target.room.siteId}:${target.room.roomId}`
      : `iptv:${target.channel.id}:${target.channel.url}`;
    return `${identity}:${props.controller.activeFor(target) ? "active" : "idle"}`;
  });
  const selection = linkedSignal<RecordingTarget | null>(() => {
    selectionKey();
    return null;
  });
  const includeDanmaku = signal(true);
  const continueOnLeave = signal(true);
  const loading = signal(false);
  const active = () => props.target ? props.controller.activeFor(props.target) : undefined;
  const busy = () => loading() || Boolean(props.target && props.controller.busy(props.target));
  const label = () => active() ? "停止录制并保存" : busy() ? "正在开始录制" : "开始录制";
  let disposed = false;
  cleanup(() => {
    disposed = true;
    props.onDialogOpenChange(false);
  });

  async function press() {
    if (busy()) return;
    const item = active();
    if (item) {
      void props.controller.stop(item);
      return;
    }
    const target = props.target;
    if (!target) return;
    loading.set(true);
    try {
      const defaults = target.kind === "live" && await Recording.defaultIncludeDanmaku();
      if (disposed || !sameTarget(props.target, target)) return;
      includeDanmaku.set(defaults);
      continueOnLeave.set(true);
      selection.set(target);
      props.onDialogOpenChange(true);
    } catch (error) {
      props.controller.notify(`无法读取录制设置：${recordingMessage(error)}`, true);
    } finally {
      if (!disposed) loading.set(false);
    }
  }

  async function confirm() {
    const target = selection();
    if (!target || !sameTarget(props.target, target)) return;
    selection.set(null);
    try {
      const saved = await props.controller.start(target, {
        includeDanmaku: target.kind === "live" && includeDanmaku(),
        continueOnLeave: continueOnLeave(),
      });
      if (saved) props.controller.notify(`正在录制「${saved.title}」`);
    } catch (error) {
      props.controller.notify(`开始录制失败：${recordingMessage(error)}`, true);
    }
  }

  return (
    <MediaPanel
      title="开始录制"
      open={selection() !== null}
      placement="bottom"
      margin={12}
      popupClass="w-80"
      onOpenChange={(open) => {
        if (open) void press();
        else selection.set(null);
      }}
      onClose={() => { if (!selection()) props.onDialogOpenChange(false); }}
      trigger={(onPress) => (
        <Button
          onPress={onPress}
          variant="media"
          size="media"
          accessibilityLabel={label()}
          selected={Boolean(active())}
          class={selection() ? "bg-media-control-hover" : undefined}
          disabled={!props.target || busy()}
          testID={props.testID}
        >
          <SwapIcon name={active() ? "square" : "circle-dot"} size={mediaIconSize()} tone={active() ? "destructive" : "media"} />
        </Button>
      )}
    >
      <View testID={`${props.testID}-dialog`} class={isMobile ? "gap-3" : "gap-3 p-3"}>
        <If when={!isMobile}><Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-media-controls-foreground">开始录制</Text></If>
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-sm text-media-controls-foreground">包含弹幕</Text>
          <Switch
            {...settingsSwitchStyle}
            accessibilityLabel="包含弹幕"
            checked={selection()?.kind === "live" && includeDanmaku()}
            disabled={selection()?.kind !== "live"}
            testID={`${props.testID}-danmaku`}
            onChange={({ checked }) => includeDanmaku.set(checked)}
          />
        </View>
        <If when={selection()?.kind === "iptv"}>
          <Text class="text-xs text-media-controls-foreground/70">IPTV 频道没有应用内弹幕。</Text>
        </If>
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-sm text-media-controls-foreground">离开页面后继续录制</Text>
          <Switch
            {...settingsSwitchStyle}
            accessibilityLabel="离开页面后继续录制"
            checked={continueOnLeave()}
            testID={`${props.testID}-continue-on-leave`}
            onChange={({ checked }) => continueOnLeave.set(checked)}
          />
        </View>
        <Button class="self-end" accessibilityLabel="开始录制" size="compact" variant="primary" testID={`${props.testID}-start`} onPress={() => void confirm()}>
          <Icon name="circle-dot" size={14} tone="primary-foreground" />
          <Text class="text-sm font-medium text-primary-foreground">开始录制</Text>
        </Button>
      </View>
    </MediaPanel>
  );
}
