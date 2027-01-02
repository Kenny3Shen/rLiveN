import { effect, platform, View } from "nsh";
import { isMobile } from "../shell/device";
import { useFeedback } from "../ui";
import { setTabTransitionPreference, tabTransitionPreference, tabTransitionWriteFailed } from "../ui/tabTransitionPreference";
import { SettingsChoiceButton } from "./SettingsChoiceButton";
import { AccentColorSetting } from "./AccentColorSetting";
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

const tabTransitionOptions = [
  { value: "slide", label: "滑动" },
  { value: "fade", label: "淡入" },
] as const;

export function AppearanceSettingsSection(props: { onDialogOpenChange: (open: boolean) => void }) {
  const notify = useFeedback("theme-write");
  const notifyBackdrop = useFeedback("backdrop-write");
  const notifyTransition = useFeedback("tab-transition-write");
  effect(() => {
    notify(themeWriteFailed() ? { kind: "error", text: "仅本次生效" } : null);
  });
  effect(() => {
    notifyBackdrop(backdropWriteFailed() ? { kind: "error", text: "窗口背景仅本次生效" } : null);
  });
  effect(() => {
    notifyTransition(tabTransitionWriteFailed() ? {
      kind: "error",
      text: "页签切换动画仅本次生效",
      retry: () => void setTabTransitionPreference(tabTransitionPreference()),
    } : null);
  });

  return (
    <SettingsSectionFrame title="外观" testID="theme-settings">
      <SettingsRow
        last={!isMobile && platform.os !== "windows"}
        wrap={isMobile}
        title={<SettingsLabel title="亮暗模式" hint="可固定使用浅色或深色，也可跟随系统切换。" />}
        control={
          <View class="max-w-full flex-row flex-wrap items-center justify-end gap-1">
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
      <If when={isMobile || platform.os === "windows"}>
        <AccentColorSetting onDialogOpenChange={props.onDialogOpenChange} />
      </If>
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
        />
        <SettingsRow
          title="页签切换动画"
          hint="系统开启减少动态效果时，页签会直接切换。"
          control={
            <View class="flex-row items-center gap-1">
              {tabTransitionOptions.map(({ value, label }) => (
                <SettingsChoiceButton
                  label={label}
                  selected={tabTransitionPreference() === value}
                  testID={`tab-transition-${value}`}
                  onPress={() => void setTabTransitionPreference(value)}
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
