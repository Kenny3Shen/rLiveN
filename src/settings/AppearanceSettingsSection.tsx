import { effect, platform, View } from "nsh";
import { useFeedback } from "../ui";
import { SettingsChoiceButton } from "./SettingsChoiceButton";
import { backdropWriteFailed, setWindowBackground, windowBackdrop, windowBackgrounds } from "./windowBackdrop";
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
  const notify = useFeedback("theme-write");
  const notifyBackdrop = useFeedback("backdrop-write");
  effect(() => {
    notify(themeWriteFailed() ? { kind: "error", text: "仅本次生效" } : null);
  });
  effect(() => {
    notifyBackdrop(backdropWriteFailed() ? { kind: "error", text: "窗口背景仅本次生效" } : null);
  });

  return (
    <SettingsSectionFrame title="外观" testID="theme-settings">
      <SettingsRow
        last={platform.os !== "windows"}
        title={<SettingsLabel title="亮暗模式" hint="可固定使用浅色或深色，也可跟随系统切换。" />}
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
      <If when={platform.os === "windows"}>
        <SettingsRow
          title="窗口背景"
          hint="Mica、Mica Alt 和亚克力需要 Windows 11 22H2 或更高版本，并开启系统透明效果。"
          control={
            <View class="flex-row items-center gap-1">
              {windowBackgrounds.map(option => (
                <SettingsChoiceButton
                  label={option.label}
                  selected={windowBackdrop() === option.backdrop}
                  testID={`window-background-${option.value}`}
                  onPress={() => void setWindowBackground(option)}
                />
              ))}
            </View>
          }
          last
        />
      </If>
    </SettingsSectionFrame>
  );
}
