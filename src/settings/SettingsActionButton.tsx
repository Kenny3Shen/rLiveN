import { Text } from "nsh";
import { Button, Icon, type IconName } from "../ui";
import { isMobile } from "../shell/device";

export function SettingsActionButton(props: {
  label: string;
  icon: IconName;
  testID: string;
  appearance?: "default" | "compact";
  variant?: "secondary" | "primary";
  disabled?: boolean;
  loading?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  class?: string;
  onPress?: () => void;
}) {
  const compact = () => props.appearance === "compact";
  const primary = () => props.variant === "primary";

  return (
    <Button
      size={compact() ? "compact" : "sm"}
      variant={primary() ? "commit" : "secondary"}
      class={`${compact() ? "gap-1 rounded-[9.6px] pl-1.5 pr-2.5" : "gap-1.5 rounded-(--radius) pl-2 pr-2.5"} ${
        primary() ? "border border-transparent" : "bg-background"
      } ${props.class ?? ""}`}
      testID={props.testID}
      disabled={props.disabled}
      loading={props.loading}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityHint={props.accessibilityHint}
      onPress={props.onPress}
    >
      <Icon
        name={props.icon}
        size={compact() ? 14 : isMobile ? 15 : 16}
        tone={primary() ? "control-active-foreground" : "foreground"}
      />
      <Text
        class={`${compact() ? "text-[12.8px] leading-[19.2px]" : isMobile ? "text-[13px] leading-[18px]" : "text-sm leading-5"} font-medium ${
          primary() ? "text-control-active-foreground" : "text-foreground"
        }`}
      >
        {props.label}
      </Text>
    </Button>
  );
}
