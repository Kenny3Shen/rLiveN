import { Text, token, View } from "nsh";
import { Icon } from "./Icon";

const labelClass = "font-medium leading-4 tabular-nums text-media-controls-foreground";
const labelStyle = () => ({ textShadow: [{ x: 0, y: 1, blur: 3, color: token("media-title-shadow") }] });

export function CoverLabels(props: {
  portrait?: boolean;
  views?: string;
  duration?: string;
  audience?: string;
  offline?: boolean;
  compact?: boolean;
  testID?: string;
}) {
  return (
    <>
      <If when={props.portrait}>
        <Text class="pointer-events-none absolute left-2 top-2 rounded-md bg-primary px-1.5 py-0.5 text-xs font-medium leading-4 text-primary-foreground">竖屏</Text>
      </If>
      <If when={props.views || props.duration || props.audience}>
        <View
          testID={props.testID}
          class={`pointer-events-none absolute inset-x-0 bottom-0 flex-row items-center gap-1 bg-linear-to-t from-media-stage/75 to-transparent ${props.compact ? "px-1.5 pb-1 pt-3" : "px-2 pb-1.5 pt-4"}`}
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-0.5">
            <If when={props.views}>
              <Icon name="circle-play" size={12} tone="media" />
              <Text maxFontSizeMultiplier={1.3} class={`min-w-0 shrink truncate text-[11px] ${labelClass}`} style={labelStyle()}>{props.views}</Text>
            </If>
          </View>
          <If when={props.audience && !props.offline}><Icon name="flame" tone="media-heat" size={12} /></If>
          <If when={props.audience || props.duration}>
            <Text
              maxFontSizeMultiplier={1.3}
              class={`shrink-0 ${props.audience ? "text-xs" : "text-[11px]"} ${labelClass}`}
              style={labelStyle()}
            >{props.audience || props.duration}</Text>
          </If>
        </View>
      </If>
    </>
  );
}
