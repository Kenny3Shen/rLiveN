import { safeArea, View } from "nsh";
import { IconButton } from "../ui";

export function PlayerLockButton(props: { locked: boolean; onPress: () => void; testID: string }) {
  return (
    <View
      class="absolute inset-y-0 left-0 z-30 justify-center pl-3"
      style={{ paddingLeft: Math.max(12, safeArea().left), pointerEvents: "box-none" }}
    >
      <IconButton
        icon={props.locked ? "lock-open" : "lock"}
        label={props.locked ? "解锁播放器" : "锁定播放器"}
        accessibilityHint={props.locked ? "恢复全屏播放器控制" : "隐藏控制栏并锁定播放画面"}
        selected={props.locked}
        size="media"
        tone="media"
        testID={props.testID}
        onPress={props.onPress}
      />
    </View>
  );
}
