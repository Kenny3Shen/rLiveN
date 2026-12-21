import type { JSX } from "nsh";
import { Text, View } from "nsh";
import { Button, FeedbackToasts, Icon } from "../ui";
import { createEntrance } from "../ui/motion";
import {
  settingsSectionLabel,
  type SettingsSectionId,
} from "./SettingsOverview";
import { SettingsScroll } from "./SettingsSectionFrame";
import { isMobile } from "../shell/device";

export function SettingsDetail(props: {
  section: () => SettingsSectionId;
  onBack: () => void;
  children?: JSX.Element;
}) {
  const prefix = () => `settings-${props.section()}`;
  const entrance = createEntrance("forward");

  const header = (
    <View class={`${isMobile ? "h-14 shrink-0" : "-mr-2.5 pb-4"} flex-row items-center gap-3 border-b border-border-subtle`}>
      <View class={`${isMobile ? "size-12" : "size-11"} shrink-0 justify-center`}>
        <Button
          variant="ghost"
          size={isMobile ? "icon" : "iconSm"}
          class={isMobile ? "size-12" : "size-9"}
          accessibilityLabel="返回设置首页"
          testID={`${prefix()}-back`}
          onPress={props.onBack}
        >
          <Icon name="arrow-left" size={16} tone="foreground" />
        </Button>
      </View>
      <Text
        role="header"
        accessibilityLevel={1}
        class="min-w-0 flex-1 truncate text-xl font-semibold leading-7 text-foreground"
      >
        {settingsSectionLabel(props.section())}
      </Text>
    </View>
  );
  return (
    <SettingsScroll testID={`${prefix()}-scroll`} frameTestID="settings-detail" header={isMobile ? header : undefined}
      contentClass={isMobile ? "py-4" : "gap-5"} style={entrance}>
      {isMobile ? null : header}
      <FeedbackToasts>
        <View class="w-full max-w-4xl flex-col gap-4">{props.children}</View>
      </FeedbackToasts>
    </SettingsScroll>
  );
}
