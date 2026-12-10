import type { NotificationPermission } from "nsh";
import { Text, View } from "nsh";
import { Switch } from "nsh/base";
import { Badge, Button, type BadgeTone } from "../ui";
import {
  SettingsRow,
  SettingsSectionFrame,
  settingsSwitchStyle,
} from "./SettingsSectionFrame";

export type LiveStartNotificationControls = {
  enabled(): boolean;
  state(): "loading" | "ready" | "error";
  permission(): NotificationPermission | "loading" | "error";
  pending(): boolean;
  error(): string | null;
  setEnabled(enabled: boolean): void;
  requestPermission(): void;
  reload(): void;
  refreshPermission(): void;
};

type PermissionView = NotificationPermission | "loading" | "error";

type PermissionPresentation = {
  label: string;
  tone: BadgeTone;
  description: string;
};

function permissionPresentation(permission: PermissionView): PermissionPresentation {
  switch (permission) {
    case "granted":
      return {
        label: "已授权",
        tone: "secondary",
        description: "系统通知权限已授权，开播时可同时显示系统与应用内提醒。",
      };
    case "default":
      return {
        label: "未授权",
        tone: "outline",
        description: "系统通知权限尚未授权，当前只能收到应用内提醒。",
      };
    case "denied":
      return {
        label: "已拒绝",
        tone: "danger",
        description: "系统已拒绝 rLiveN 的通知权限，请在系统设置中重新允许。",
      };
    case "unavailable":
      return {
        label: "不可用",
        tone: "muted",
        description: "当前设备不支持系统通知，开播时只显示应用内提醒。",
      };
    case "loading":
      return {
        label: "读取中",
        tone: "outline",
        description: "正在读取系统通知权限。",
      };
    case "error":
      return {
        label: "读取失败",
        tone: "danger",
        description: "暂时无法读取系统通知权限，请稍后重试。",
      };
  }
}

export function LiveStartNotificationSettingsSection(props: {
  controls: LiveStartNotificationControls;
}) {
  const controls = () => props.controls;
  const presentation = () => permissionPresentation(controls().permission());
  const permissionError = () => controls().permission() === "error";
  const canRequestPermission = () =>
    controls().permission() === "default" && controls().enabled();

  return (
    <SettingsSectionFrame title="开播通知" testID="live-start-notifications-section">
      <If when={controls().state() === "loading"}>
        <SettingsRow testID="live-start-notifications-loading" title="正在读取开播通知设置" last />
      </If>

      <If when={controls().state() === "error"}>
        <View testID="live-start-notifications-load-error" class="gap-3 px-4 py-3">
          <View class="gap-0.5">
            <Text class="text-sm font-medium leading-5 text-foreground">开播通知设置读取失败</Text>
            <Text class="text-sm leading-[21px] text-muted-foreground">
              {controls().error() ?? "请确认本机设置可读后重试。"}
            </Text>
          </View>
          <Button
            label="重试"
            size="sm"
            accessibilityLabel="重试读取开播通知设置"
            testID="live-start-notifications-load-retry"
            onPress={controls().reload}
          />
        </View>
      </If>

      <If when={controls().state() === "ready"}>
        <SettingsRow
          testID="live-start-notifications-enabled"
          title="关注主播开播提醒"
          description="应用运行期间每分钟检查已关注主播。关闭应用后停止提醒。"
          control={
            <Switch
              testID="live-start-notifications-toggle"
              checked={controls().enabled()}
              disabled={controls().pending()}
              accessibilityLabel="关注主播开播提醒"
              accessibilityDescription={
                controls().enabled()
                  ? "已开启，关闭后停止发送开播提醒"
                  : "已关闭，打开后在应用运行期间发送开播提醒"
              }
              {...settingsSwitchStyle}
              onChange={({ checked }) => controls().setEnabled(checked)}
            />
          }
        />

        <SettingsRow
          testID="live-start-notifications-permission-row"
          last={controls().error() === null}
          title={
            <View class="flex-row items-center gap-2">
              <Text class="text-sm font-medium leading-5 text-foreground">系统通知权限</Text>
              <Badge
                testID="live-start-notifications-permission"
                label={presentation().label}
                tone={presentation().tone}
                pill
              />
            </View>
          }
          description={presentation().description}
          control={
            permissionError() ? (
              <Button
                label="重试"
                size="sm"
                disabled={controls().pending()}
                accessibilityLabel="重试读取系统通知权限"
                testID="live-start-notifications-permission-retry"
                onPress={controls().refreshPermission}
              />
            ) : canRequestPermission() ? (
              <Button
                label="请求权限"
                size="sm"
                variant="primary"
                loading={controls().pending()}
                accessibilityLabel="请求系统通知权限"
                testID="live-start-notifications-permission-request"
                onPress={controls().requestPermission}
              />
            ) : undefined
          }
        />

        <If when={controls().error()}>
          {(error) => (
            <View class="flex-row items-center justify-between gap-3 px-4 py-3">
              <Text
                testID="live-start-notifications-error"
                role="alert"
                accessibilityLiveRegion="polite"
                accessibilityLabel={error()}
                class="min-w-0 flex-1 text-sm text-destructive"
              >
                {error()}
              </Text>
              <Button
                label="重试"
                size="sm"
                disabled={controls().pending()}
                accessibilityLabel="重试读取开播通知设置"
                testID="live-start-notifications-retry"
                onPress={controls().reload}
              />
            </View>
          )}
        </If>
      </If>
    </SettingsSectionFrame>
  );
}
