import { platform, Text, View, type JSX } from "nsh";
import { Button } from "../ui";

export function PlayerFailureCard(props: {
  title: string;
  message?: string;
  testID?: string;
  retryTestID?: string;
  retryLabel?: string;
  retryDisabled?: boolean;
  onClose: () => void;
  onRetry: () => void;
  children?: JSX.Element;
}) {
  return (
    <View class="absolute inset-0 z-20 items-center justify-center px-5" style={{ pointerEvents: "box-none" }}>
      <View testID={props.testID} class="w-[260px] max-w-full gap-3 rounded-2xl border border-media-controls-foreground/10 bg-media-popover p-3 shadow-lg">
        <View class="gap-1 px-1">
          <Text role="alert" accessibilityLiveRegion="polite" class="text-sm font-semibold text-media-controls-foreground">{props.title}</Text>
          <If when={props.message}>
            <Text class="text-sm leading-5 text-media-controls-foreground/80">{props.message}</Text>
          </If>
        </View>
        <View class="flex-row gap-2">
          <Button variant="media" size="sm" class={`flex-1 rounded-full bg-media-control-hover ${platform.desktop ? "" : "min-h-12"}`} label="关闭" onPress={props.onClose} />
          <Button variant="primary" size="sm" class={`flex-1 rounded-full ${platform.desktop ? "" : "min-h-12"}`} label="重试" accessibilityLabel={props.retryLabel} testID={props.retryTestID} disabled={props.retryDisabled} onPress={props.onRetry} />
        </View>
        {props.children}
      </View>
    </View>
  );
}
