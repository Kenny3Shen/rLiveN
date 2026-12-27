import { Scroll, Text, View, type JSX, type StyleProp, type ViewStyle } from "nsh";
import type { ScrollbarTheme } from "nsh/base";
import { AlertDialog, IconButton } from "../ui";
import { colorMotion, thumbMotion } from "../ui/motion";
import { isMobile } from "../shell/device";

const settingsScrollbar: ScrollbarTheme = {
  mode: "hover",
  vertical: {
    class: "absolute inset-y-0 right-0 w-2.5 px-0.5",
    thumbClass: "rounded-full bg-muted-foreground/40",
    accessibilityLabel: "设置列表滚动条",
  },
};

export function SettingsScroll(props: {
  testID: string;
  frameTestID?: string;
  header?: JSX.Element;
  contentClass?: string;
  style?: StyleProp<ViewStyle>;
  children?: JSX.Element;
}) {
  return (
    <View testID={props.frameTestID} style={props.style} class="min-h-0 flex-1">
      <If when={props.header}>
        <View class={isMobile ? "shrink-0 px-4" : "shrink-0 px-5 pt-5"}>{props.header}</View>
      </If>
      <Scroll
        testID={props.testID}
        class="min-h-0 w-full flex-1"
        contentClass={isMobile ? (props.header ? "px-4 py-4" : "p-4") : "p-5"}
        scrollbar={settingsScrollbar}
        scrollbarInset={{ top: 12, bottom: 12 }}
      >
        <View class={`mx-auto min-h-full w-full max-w-6xl flex-col ${props.contentClass ?? ""}`}>
          {props.children}
        </View>
      </Scroll>
    </View>
  );
}

export const settingsSwitchStyle = {
  class: `shrink-0 rounded-full ${isMobile ? "p-2" : ""} outline-none focus-visible:ring-2 focus-visible:ring-ring`,
  hitSlop: isMobile
    ? { left: 16, right: 16, top: 16, bottom: 16 }
    : { left: 12, right: 12, top: 8, bottom: 8 },
  trackClass:
    `h-[18.4px] w-8 justify-center rounded-full bg-input p-0 checked:bg-control-active checked:hover:bg-control-active/85 checked:active:bg-control-active/75 disabled:opacity-50 ${colorMotion}`,
  thumbClass:
    `size-4 translate-x-[1.2px] rounded-full bg-background checked:translate-x-[15px] ${thumbMotion}`,
};

export function SettingsSectionFrame(props: {
  title: string;
  hint?: string;
  compact?: boolean;
  children?: JSX.Element;
  testID?: string;
  class?: string;
}) {
  return (
    <View
      testID={props.testID}
      role="group"
      accessibilityLabel={props.title}
      class={`overflow-hidden rounded-[16.8px] border border-border/80 bg-card/80 ${props.class ?? ""}`}
    >
      <View class={`flex-row items-center gap-2 border-b border-border-subtle bg-muted/20 ${isMobile && props.compact ? "px-3 py-2" : "px-4 py-2.5"}`}>
        <Text
          role="header"
          accessibilityLevel={2}
          class={`${isMobile && props.compact ? "text-[13px]" : "text-sm"} font-semibold leading-5 text-foreground`}
        >
          {props.title}
        </Text>
        <SettingsHelp title={props.title} hint={props.hint} compact={props.compact} />
      </View>
      <View class="flex-col">{props.children}</View>
    </View>
  );
}

export function SettingsRow(props: {
  title: JSX.Element | string;
  hint?: string;
  status?: string;
  control?: JSX.Element;
  testID?: string;
  last?: boolean;
  class?: string;
  compact?: boolean;
  wrap?: boolean;
}) {
  const mobileCompact = () => isMobile && Boolean(props.compact);
  return (
    <View
      testID={props.testID}
      class={`relative w-full flex-row gap-2 ${mobileCompact() ? "px-3" : "px-4"} ${
        isMobile
          ? `${mobileCompact() ? "min-h-11 py-1.5" : "min-h-12 py-2"} ${props.wrap ? "flex-wrap" : ""} items-center justify-between`
          : props.compact
            ? "min-h-14 items-center"
            : props.status === undefined
              ? "h-14 items-center"
              : "min-h-[67px] items-center py-3"
      } ${props.class ?? ""}`}
    >
      <View class={`min-w-0 flex-1 flex-col gap-0.5 ${isMobile && props.wrap ? "min-w-24" : ""}`}>
        {typeof props.title === "string" ? (
          <SettingsLabel title={props.title} hint={props.hint} compact={props.compact} />
        ) : (
          props.title
        )}
        <If when={props.status}>
          <Text class={`${mobileCompact() ? "text-xs leading-4" : "text-sm leading-[21px]"} font-normal text-muted-foreground`}>{props.status}</Text>
        </If>
      </View>
      {props.control}
      <If when={!props.last}>
        <View accessible={false} class="absolute inset-x-0 bottom-0 h-px bg-border-subtle" />
      </If>
    </View>
  );
}

export function SettingsLabel(props: { title: string; hint?: string; compact?: boolean }) {
  const mobileCompact = () => isMobile && Boolean(props.compact);
  return (
    <View class={`flex-row items-center ${isMobile ? "min-w-0 gap-1" : "gap-2"} ${props.compact ? "min-w-0" : ""}`}>
      <Text
        class={`${mobileCompact() ? "min-w-0 shrink text-[13px] leading-[18px]" : isMobile ? "min-w-0 shrink text-sm leading-5" : "text-sm leading-5"} font-medium text-foreground ${
          props.compact && !isMobile ? "min-w-0 shrink truncate whitespace-nowrap" : ""
        }`}
      >
        {props.title}
      </Text>
      <SettingsHelp title={props.title} hint={props.hint} compact={props.compact} />
    </View>
  );
}

function SettingsHelp(props: { title: string; hint?: string; compact?: boolean }) {
  return (
    <If when={props.hint}>
      {(hint) => (
        <IconButton
          icon="info"
          iconSize={isMobile ? (props.compact ? 14 : 16) : 14}
          size="iconXs"
          class={isMobile ? "rounded-full hover:bg-transparent" : "size-4 rounded-full hover:bg-transparent"}
          onPress={isMobile ? () => void AlertDialog.show({
            title: props.title,
            description: hint(),
            actions: [{ id: "close", label: "知道了" }],
            closeOnEscape: true,
            closeOnBackdropPress: true,
          }) : undefined}
          label={`查看${props.title}说明`}
          accessibilityHint={hint()}
          tooltip={hint()}
        />
      )}
    </If>
  );
}
