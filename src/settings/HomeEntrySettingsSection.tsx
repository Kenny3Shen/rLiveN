import { Text, View } from "nsh";
import { Button, Icon, Switch } from "../ui";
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
          <Switch
            testID={props.id === "iptv" ? "home-entry-iptv" : "home-entry-video-switch"}
            checked={props.entry?.visible() ?? false}
            disabled={!props.entry || props.entry.pending() || props.entry.state() !== "ready"}
            accessibilityLabel={props.label}
            accessibilityDescription={loadFailed() ? "主页入口设置读取失败，暂时无法修改" : undefined}
            {...settingsSwitchStyle}
            onChange={({ checked }) => props.entry?.setVisible(checked)}
          />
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

      <If when={props.entry?.error()}>
        {(message) => (
          <View class="flex-row items-center justify-between gap-3 px-4 pb-3">
            <Text
              testID={`${prefix}-${loadFailed() ? "load" : "save"}-error`}
              role="alert"
              accessibilityLiveRegion="polite"
              accessibilityLabel={message()}
              class="min-w-0 flex-1 text-sm text-destructive"
            >
              {message()}
            </Text>
            <Button
              label="重试"
              size="sm"
              disabled={props.entry?.pending()}
              accessibilityLabel={
                loadFailed() ? "重试读取主页入口设置" : "重试保存主页入口设置"
              }
              testID={`${prefix}-${loadFailed() ? "load" : "save"}-retry`}
              onPress={() => props.entry?.retry()}
            />
          </View>
        )}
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
