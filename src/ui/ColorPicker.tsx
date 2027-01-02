import { View, type JSX } from "nsh";
import { ColorArea, ColorPicker as BaseColorPicker, ColorSlider, ColorSwatch } from "nsh/base";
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
      class="size-8 shrink-0 justify-center rounded-full p-0"
      testID={props.testID}
      checked={props.checked}
      accessibilityLabel={props.label}
      tooltip={<TooltipHint label={props.label} />}
      onChange={props.onChange}
      indicator={
        <View accessible={false} class="size-6 items-center justify-center rounded-full border border-foreground/10"
          style={{ backgroundColor: props.color }}>
          <View class={`size-4 items-center justify-center rounded-full bg-popover opacity-0 group-checked:opacity-100 ${markMotion}`}>
            <Icon name="check" size={12} tone="popover" />
          </View>
        </View>
      }
    />
  );
}

const thumbClass = `size-4 rounded-full border-2 border-popover shadow-md active:border-foreground ${focusClass}`;

export function ColorPicker(props: {
  value: string | null;
  onChange: (hex: string) => void;
  children: JSX.Element;
}) {
  return (
    <BaseColorPicker class="gap-3" value={props.value} format="hex"
      onChange={({ formatted }) => props.onChange(formatted.toUpperCase())}>
      <ColorArea accessibilityLabel="饱和度与亮度" class="h-40" panelClass="rounded-lg" thumbClass={thumbClass} fillThumb />
      <ColorSlider accessibilityLabel="色相" channel="hue" class="h-6 justify-center px-2"
        trackClass="h-3 rounded-full" thumbClass={thumbClass} fillThumb />
      <View class="flex-row items-center gap-2">
        <ColorSwatch accessibilityLabel="颜色预览" class="size-8 shrink-0 rounded-lg border border-foreground/20" />
        {props.children}
      </View>
    </BaseColorPicker>
  );
}
