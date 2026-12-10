import { Text, View } from "nsh";
import { Icon, IconButton } from "../ui";

export function PlayerAudioOnlyButton(props: {
  active: boolean;
  disabled?: boolean;
  testID: string;
  onPress: () => void;
}) {
  return (
    <IconButton
      icon={props.active ? "headphones" : "video-off"}
      label={props.active ? "恢复画面" : "仅播声音"}
      size="media"
      placement="bottom"
      selected={props.active}
      disabled={props.disabled}
      testID={props.testID}
      onPress={props.onPress}
    />
  );
}

export function PlayerAudioOnlyIndicator(props: { testID: string }) {
  return (
    <View
      testID={props.testID}
      accessibilityLabel="仅播声音"
      accessibilityLiveRegion="polite"
      class="absolute inset-0 z-10 items-center justify-center gap-[7.2px]"
      style={{ pointerEvents: "none" }}
    >
      <Icon name="headphones" size={32.4} tone="media" class="opacity-[0.72]" />
      <Text class="text-sm font-medium leading-5 text-media-controls-foreground/72">
        仅播声音
      </Text>
    </View>
  );
}
