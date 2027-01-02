import { effect, signal, Text, View, type InputRef, type ViewRef } from "nsh";
import { Button, Dialog, Input, RadioGroup, useFeedback } from "../ui";
import { ColorChoice, ColorPicker } from "../ui/ColorPicker";
import { dialogFooterClass } from "../ui/styles";
import {
  accentPreference, accentPresets, accentWriteFailed, currentAccentColor, normalizeAccentHex, setAccentPreference,
} from "./accentColor";
import { SettingsChoiceButton } from "./SettingsChoiceButton";
import { SettingsLabel, SettingsRow } from "./SettingsSectionFrame";

export function AccentColorSetting(props: { onDialogOpenChange: (open: boolean) => void }) {
  const open = signal(false);
  const draft = signal("");
  const tried = signal(false);
  const error = signal<ViewRef | null>(null);
  let input: InputRef | undefined;
  const hex = () => normalizeAccentHex(draft());
  const invalid = () => tried() && !hex();
  const custom = () => accentPreference().startsWith("#") && !accentPresets.some(option => option.color === accentPreference());
  const notify = useFeedback("accent-write");

  effect(() => {
    notify(accentWriteFailed() ? {
      kind: "error",
      text: "强调色仅本次生效",
      retryLabel: "重试保存强调色",
      retry: () => void setAccentPreference(accentPreference()),
    } : null);
  });

  function show(next: boolean) {
    if (next) {
      draft.set(currentAccentColor());
      tried.set(false);
    }
    open.set(next);
    props.onDialogOpenChange(next);
  }

  function apply(value: string | null) {
    if (!value) {
      tried.set(true);
      input?.focus();
      return;
    }
    setAccentPreference(value);
    show(false);
  }

  return (
    <>
      <SettingsRow
        compact
        class="py-2"
        title={
          <View class="flex-row flex-wrap items-center gap-2">
            <SettingsLabel title="强调色" hint="用于按钮、选中项和高亮显示。可跟随 Windows、选择预设或自定义颜色。" />
            <If when={accentPreference() === "default"}>
              <Text class="text-xs text-muted-foreground">默认</Text>
            </If>
            <If when={custom()}>
              <View class="size-4 rounded-full border border-foreground/20" style={{ backgroundColor: currentAccentColor() }} />
              <Text class="font-mono text-xs text-muted-foreground">{currentAccentColor()}</Text>
            </If>
          </View>
        }
        control={
          <View class="max-w-[75%] shrink flex-row flex-wrap items-center justify-end gap-1">
            <SettingsChoiceButton label="Windows 颜色" selected={accentPreference() === "windows"}
              testID="accent-windows" onPress={() => setAccentPreference("windows")} />
            <RadioGroup axis="horizontal" accessibilityLabel="预设强调色" class="max-w-full flex-wrap justify-end gap-0">
              {accentPresets.map(({ label, color }) => (
                <ColorChoice label={label} color={color} checked={accentPreference() === color}
                  testID={`accent-preset-${color.slice(1)}`} onChange={() => setAccentPreference(color)} />
              ))}
            </RadioGroup>
            <SettingsChoiceButton label="自定义颜色…" accessibilityLabel="自定义颜色" selected={custom() || open()}
              testID="accent-custom" onPress={() => show(true)} />
          </View>
        }
      />
      <Dialog open={open()} testID="accent-dialog" accessibilityLabel="自定义强调色"
        class="m-auto w-96 max-w-full overflow-hidden rounded-(--radius-card)"
        onOpenChange={({ open }) => show(open)}>
        <View class="gap-4 p-4">
          <Text role="header" class="text-base font-semibold text-popover-foreground">自定义强调色</Text>
          <ColorPicker value={hex()} onChange={draft.set}>
            <Text class="text-sm text-popover-foreground">十六进制色值</Text>
            <Input testID="accent-hex" accessibilityLabel="十六进制色值" placeholder="#RRGGBB"
              ref={(node) => { input = node; }} selectTextOnFocus autoCorrect={false} submitBehavior="submit"
              accessibilityState={{ invalid: invalid() }} accessibilityDescribedBy={invalid() ? error() : null}
              class={`min-w-0 flex-1 font-mono ${invalid() ? "border-destructive" : ""}`}
              value={draft()} onChange={({ value }) => draft.set(value)} onSubmit={() => apply(hex())} />
          </ColorPicker>
          <If when={invalid()}>
            <Text ref={error.set} role="alert" class="text-sm text-destructive">请输入 6 位十六进制色值，格式为 #RRGGBB。</Text>
          </If>
        </View>
        <View class={`${dialogFooterClass} py-3`}>
          <Button variant="ghost" size="sm" label="恢复默认" testID="accent-reset" onPress={() => apply("default")} />
          <View class="flex-1" />
          <Button size="sm" label="取消" testID="accent-cancel" onPress={() => show(false)} />
          <Button variant="commit" size="sm" label="应用" testID="accent-apply" onPress={() => apply(hex())} />
        </View>
      </Dialog>
    </>
  );
}
