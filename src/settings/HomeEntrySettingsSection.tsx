import { effect, Text, View } from "nsh";
import { Button, Icon, Switch, useFeedback } from "../ui";
import { isMobile } from "../shell/device";
import type { HomeEntryControls } from "./homeEntryPreference";
import {
  SettingsRow,
  SettingsSectionFrame,
  settingsSwitchStyle,
} from "./SettingsSectionFrame";

function HomeEntrySetting(props: {
  id: "video" | "iptv";
  label: string;
  entry?: HomeEntryControls["iptv"];
  last?: boolean;
}) {
  const loadFailed = () => props.entry?.state() === "error";
  const prefix = props.id === "iptv" ? "home-entry" : "home-entry-video";

  const notify = useFeedback(prefix + "-save");
  effect(() => {
    const error = !loadFailed() && props.entry?.error();
    notify(error ? {
      kind: "error",
      text: props.label + "：" + error,
      retryLabel: "重试保存主页入口设置",
      retry: () => props.entry?.retry(),
    } : null);
  });

  return (
    <>
      <SettingsRow
        testID={props.id === "video" ? "home-entry-video" : undefined}
        title={
          <View class="flex-row items-center gap-2">
            <Icon name={props.id} size={20} tone="muted" />
            <Text class={`${isMobile ? "text-base" : "text-sm"} font-medium leading-5 text-foreground`}>{props.label}</Text>
          </View>
        }
        control={
          <If when={loadFailed()} else={
            <Switch
              testID={props.id === "iptv" ? "home-entry-iptv" : "home-entry-video-switch"}
              checked={props.entry?.visible() ?? false}
              disabled={!props.entry || props.entry.pending() || props.entry.state() !== "ready"}
              accessibilityLabel={props.label}
              {...settingsSwitchStyle}
              onChange={({ checked }) => props.entry?.setVisible(checked)}
            />
          }>
            <Button label="读取失败，重试" size="compact" testID={prefix + "-load-retry"}
              accessibilityLabel="重试读取主页入口设置" onPress={() => props.entry?.retry()} />
          </If>
        }
        last={props.last}
      />

      <If when={props.entry?.state() === "loading"}>
        <View class="px-4 pb-3">
          <Text
            testID={`${prefix}-loading`}
            accessibilityLiveRegion="polite"
            class="text-sm text-muted-foreground"
          >
            正在读取主页入口设置
          </Text>
        </View>
      </If>
    </>
  );
}

export function HomeEntrySettingsSection(props: { homeEntry: HomeEntryControls }) {
  return (
    <SettingsSectionFrame title="主页入口" testID="home-entry-settings">
      <If when={props.homeEntry.video}>
        {(entry) => <HomeEntrySetting id="video" label="视频" entry={entry()} />}
      </If>
      <HomeEntrySetting id="iptv" label="IPTV" entry={props.homeEntry.iptv} last />
    </SettingsSectionFrame>
  );
}
