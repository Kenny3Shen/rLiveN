import { Image, Text, View } from "nsh";
import brand from "../../assets/rlive.png";
import { hasWindowBackdrop } from "../settings/windowBackdrop";
import { layout, WindowTitleBar } from "../ui";

export function ShellTitleBar() {
  return (
    <WindowTitleBar
      testID="shell-titlebar"
      class={hasWindowBackdrop() ? "bg-sidebar/20" : "bg-sidebar"}
      accessibilityLabel="应用标题栏"
    >
      <View
        class="flex-row items-center gap-2 px-3"
        style={{ height: layout.titleBarHeight - 1 }}
      >
        <Image src={brand} accessible={false} accessibilityElementsHidden style={{ width: 18, height: 18, objectFit: "contain" }} />
        <Text class="text-xs font-medium leading-4 tracking-[0.12px] text-foreground/85">rLiveN</Text>
      </View>
    </WindowTitleBar>
  );
}
