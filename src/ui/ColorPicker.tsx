import { View, type JSX } from "nsh";
import { ColorArea, ColorPicker as BaseColorPicker, ColorSlider, ColorSwatch } from "nsh/base";
import { isMobile } from "../shell/device";
import { Icon } from "./Icon";
import { markMotion } from "./motion";
import { Radio } from "./Radio";
import { focusClass } from "./styles";
import { TooltipHint } from "./Tooltip";

export function ColorChoice(props: {
  color: string;
  label: string;
  checked: boolean;
  testID: string;
  onChange: () => void;
}) {
  return (
    <Radio
      class={`${isMobile ? "size-12 min-w-12 basis-[19%] sm:basis-auto" : "size-8"} shrink-0 justify-center rounded-full p-0`}
      testID={props.testID}
      checked={props.checked}
      accessibilityLabel={props.label}
      tooltip={isMobile ? undefined : <TooltipHint label={props.label} />}
      onChange={props.onChange}
      indicator={
        <View accessible={false} class={`${isMobile ? "size-8" : "size-6"} items-center justify-center rounded-full border border-foreground/10`}
          style={{ backgroundColor: props.color }}>
          <View class={`size-4 items-center justify-center rounded-full bg-popover opacity-0 group-checked:opacity-100 ${markMotion}`}>
            <Icon name="check" size={12} tone="popover" />
          </View>
        </View>
      }
    />
  );
}

const thumbClass = `${isMobile ? "size-6" : "size-4"} rounded-full border-2 border-popover shadow-md active:border-foreground ${focusClass}`;

export function ColorPicker(props: {
  value: string | null;
  compact?: boolean;
  fieldOnly?: boolean;
  onChange: (hex: string) => void;
  children: JSX.Element;
}) {
  return (
    <BaseColorPicker class={props.compact ? "gap-1" : "gap-3"} value={props.value} format="hex"
      onChange={({ formatted }) => props.onChange(formatted.toUpperCase())}>
      <If when={!props.fieldOnly}>
        <ColorArea accessibilityLabel="饱和度与亮度" class={props.compact ? "h-24" : "h-40"}
          panelClass="rounded-lg" thumbClass={thumbClass} fillThumb />
        <ColorSlider accessibilityLabel="色相" channel="hue" class={isMobile ? "h-12 justify-center px-3" : "h-6 justify-center px-2"}
          trackClass="h-3 rounded-full" thumbClass={thumbClass} fillThumb />
      </If>
      <View class="flex-row items-center gap-2">
        <ColorSwatch accessibilityLabel="颜色预览" class="size-8 shrink-0 rounded-lg border border-foreground/20" />
        {props.children}
      </View>
    </BaseColorPicker>
  );
}
