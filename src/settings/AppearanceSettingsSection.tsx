import { Text, View } from "nsh";
import { SettingsChoiceButton } from "./SettingsChoiceButton";
import {
  setThemePreference,
  themePreference,
  themeWriteFailed,
} from "./themePreference";
import {
  SettingsLabel,
  SettingsRow,
  SettingsSectionFrame,
} from "./SettingsSectionFrame";

const themeOptions = [
  { value: "system", label: "跟随系统", accessibilityLabel: "跟随系统主题" },
  { value: "light", label: "浅色", accessibilityLabel: "浅色主题" },
  { value: "dark", label: "深色", accessibilityLabel: "深色主题" },
] as const;

export function AppearanceSettingsSection() {
  return (
    <SettingsSectionFrame title="外观" testID="theme-settings">
      <SettingsRow
        title={<SettingsLabel title="亮暗模式" hint="可固定使用浅色或深色，也可随 Windows 系统切换。" />}
        control={
          <View class="flex-row items-center gap-1">
            {themeOptions.map(({ value, label, accessibilityLabel }) => (
              <SettingsChoiceButton
                label={label}
                selected={themePreference() === value}
                accessibilityLabel={accessibilityLabel}
                testID={`theme-${value}`}
                onPress={() => setThemePreference(value)}
              />
            ))}
          </View>
        }
      />
      <SettingsRow
        title="动态背景效果"
        control={
          <Text
            testID="theme-dynamic-background-unavailable"
            accessibilityLabel="动态背景效果暂不可用"
            class="text-sm text-muted-foreground"
          >
            暂不可用
          </Text>
        }
        last
      />
      <If when={themeWriteFailed()}>
        <View class="px-4 pb-3">
          <Text
            testID="theme-write-error"
            role="alert"
            accessibilityLiveRegion="polite"
            class="text-sm text-destructive"
          >
            仅本次生效
          </Text>
        </View>
      </If>
    </SettingsSectionFrame>
  );
}
