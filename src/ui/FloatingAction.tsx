import { Button } from "./Button";
import { Icon, type IconName } from "./Icon";
import { TooltipHint } from "./Tooltip";

export function FloatingAction(props: {
  icon: IconName;
  label: string;
  testID?: string;
  disabled?: boolean;
  loading?: boolean;
  onPress: () => void;
}) {
  return (
    <Button
      variant="primary"
      size="fab"
      loading={props.loading}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      tooltip={<TooltipHint label={props.label} placement="left" />}
      testID={props.testID}
      onPress={props.onPress}
    >
      <Icon
        name={props.loading ? "loader-circle" : props.icon}
        tone="primary-foreground"
        size={20}
        class={props.loading ? "animate-spin motion-reduce:animate-none" : undefined}
      />
    </Button>
  );
}
