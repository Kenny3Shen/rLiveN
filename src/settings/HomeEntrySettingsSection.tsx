import { Text, View } from "nsh";
import { Switch } from "nsh/base";
import { Button, Icon } from "../ui";
import type { HomeEntryControls } from "./homeEntryPreference";
import {
  SettingsRow,
  SettingsSectionFrame,
  settingsSwitchStyle,
} from "./SettingsSectionFrame";

export function HomeEntrySettingsSection(props: {
  homeEntry: HomeEntryControls;
}) {
  const loading = () => props.homeEntry.state() === "loading";
  const loadFailed = () => props.homeEntry.state() === "error";
  const error = () => props.homeEntry.error();
  const iptvDisabled = () =>
    props.homeEntry.pending() || props.homeEntry.state() !== "ready";

  return (
    <SettingsSectionFrame title="主页入口" testID="home-entry-settings">
      <SettingsRow
        testID="home-entry-video"
        title={
          <View class="flex-row items-center gap-2">
            <Icon name="video" size={20} tone="muted" />
            <Text class="text-sm font-medium leading-5 text-foreground">视频</Text>
          </View>
        }
        control={
          <Switch
            testID="home-entry-video-switch"
            disabled
            accessibilityLabel="视频"
            accessibilityDescription="视频入口尚未接入 Windows"
            {...settingsSwitchStyle}
          />
        }
      />

      <SettingsRow
        title={
          <View class="flex-row items-center gap-2">
            <Icon name="iptv" size={20} tone="muted" />
            <Text class="text-sm font-medium leading-5 text-foreground">IPTV</Text>
          </View>
        }
        control={
          <Switch
            testID="home-entry-iptv"
            checked={props.homeEntry.iptvVisible()}
            disabled={iptvDisabled()}
            accessibilityLabel="IPTV"
            accessibilityDescription={
              loadFailed()
                ? "主页入口设置读取失败，暂时无法修改"
                : props.homeEntry.iptvVisible()
                  ? "已显示，关闭后从侧栏隐藏 IPTV"
                  : "已隐藏，打开后在侧栏显示 IPTV"
            }
            {...settingsSwitchStyle}
            onChange={({ checked }) => props.homeEntry.setIptvVisible(checked)}
          />
        }
        last
      />

      <If when={loading()}>
        <View class="px-4 pb-3">
          <Text
            testID="home-entry-loading"
            accessibilityLiveRegion="polite"
            class="text-sm text-muted-foreground"
          >
            正在读取主页入口设置
          </Text>
        </View>
      </If>

      <If when={error()}>
        {(message) => (
          <View class="flex-row items-center justify-between gap-3 px-4 pb-3">
            <Text
              testID={loadFailed() ? "home-entry-load-error" : "home-entry-save-error"}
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
              disabled={props.homeEntry.pending()}
              accessibilityLabel={
                loadFailed() ? "重试读取主页入口设置" : "重试保存主页入口设置"
              }
              testID={
                loadFailed() ? "home-entry-load-retry" : "home-entry-save-retry"
              }
              onPress={props.homeEntry.retry}
            />
          </View>
        )}
      </If>
    </SettingsSectionFrame>
  );
}
