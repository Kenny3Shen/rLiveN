import { cleanup, effect, reduceMotion, signal, Text, View } from "nsh";
import { Popover, Switch } from "nsh/base";
import { Recording } from "rlive-native";
import { settingsSwitchStyle } from "../settings/SettingsSectionFrame";
import { Button, Icon } from "../ui";
import { popupMotion } from "../ui/motion";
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
  const selection = signal<RecordingTarget | null>(null);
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

  effect(() => {
    const target = selection();
    if (target && (active() || !sameTarget(props.target, target))) selection.set(null);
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
    <Popover
      open={selection() !== null}
      placement="bottom"
      align="end"
      offset={6}
      margin={12}
      popupClass={`w-80 rounded-xl border border-media-controls-foreground/10 bg-media-popover shadow-lg ${popupMotion}`}
      popupStartingClass={reduceMotion() ? undefined : "opacity-0"}
      popupEndingClass={reduceMotion() ? undefined : "opacity-0"}
      onOpenChange={({ open }) => {
        if (open) void press();
        else selection.set(null);
      }}
      onClose={() => { if (!selection()) props.onDialogOpenChange(false); }}
      trigger={
        <Button
          variant="media"
          size="media"
          accessibilityLabel={label()}
          selected={Boolean(active())}
          class={selection() ? "bg-media-control-hover" : undefined}
          disabled={!props.target || busy()}
          testID={props.testID}
        >
          <Icon name={active() ? "square" : "circle-dot"} size={24} tone={active() ? "destructive" : "media"} />
        </Button>
      }
    >
      <View testID={`${props.testID}-dialog`} class="gap-3 p-3">
        <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-media-controls-foreground">开始录制</Text>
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
    </Popover>
  );
}
