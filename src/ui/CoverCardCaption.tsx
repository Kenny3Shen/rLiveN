import { fontScale, Text, View } from "nsh";
import { isMobile } from "../shell/device";
import { Icon } from "./Icon";
import { coverTitleClass, coverTitleHeight } from "./styles";
import { liveContentTextStyle } from "./tokens";

function captionClass(live?: boolean) {
  if (isMobile) return "gap-1 px-2.5 py-2";
  return live ? "gap-1 px-3 pb-2.5 pt-2" : "gap-1 px-2 pb-2.5 pt-2";
}

const ownerHeight = () => isMobile ? Math.ceil(16 * fontScale()) : 16;

export function CoverCardCaption(props: { title: string; owner: string; live?: boolean }) {
  return (
    <View class={`min-w-0 w-full flex-col ${captionClass(props.live)}`}>
      <Text
        class={`${coverTitleClass} text-foreground ${isMobile ? "line-clamp-2" : "truncate"}`}
        style={{ ...liveContentTextStyle, minHeight: coverTitleHeight() }}
      >
        {props.title}
      </Text>
      <View class="min-w-0 flex-row items-center gap-1" style={{ minHeight: ownerHeight() }}>
        <If when={props.owner}>
          <If when={props.live}><Icon name="user-round" size={12} tone="muted" /></If>
          <Text class="min-w-0 flex-1 truncate text-xs leading-4 text-muted-foreground">{props.owner}</Text>
        </If>
      </View>
    </View>
  );
}

export function CoverCardCaptionSkeleton(props: { live?: boolean }) {
  return (
    <View class={captionClass(props.live)}>
      <View class="justify-center gap-1" style={{ minHeight: coverTitleHeight() }}>
        <View class={isMobile ? "h-3 rounded-full bg-muted" : "h-4.5 w-4/5 rounded-full bg-muted"} />
        <If when={isMobile}><View class="h-3 w-3/5 rounded-full bg-muted" /></If>
      </View>
      <View class="flex-row items-center gap-1" style={{ minHeight: ownerHeight() }}>
        <If when={props.live}><View class="size-3 shrink-0 rounded-full bg-muted" /></If>
        <View class="h-3 w-1/2 rounded-full bg-muted" />
      </View>
    </View>
  );
}
