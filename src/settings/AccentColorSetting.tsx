import { effect, keyboardFrame, safeArea, Scroll, signal, Text, View, windowSize, type InputRef, type ViewRef } from "nsh";
import { isMobile } from "../shell/device";
import { Button, Dialog, Input, RadioGroup, useFeedback } from "../ui";
import { ColorChoice, ColorPicker } from "../ui/ColorPicker";
import { dialogFooterClass } from "../ui/styles";
import {
  accentPreference, accentPresets, accentWriteFailed, currentAccentColor, normalizeAccentHex, setAccentPreference,
  systemAccentAvailable,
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
  const availableHeight = () => windowSize().height - safeArea().top - Math.max(safeArea().bottom, keyboardFrame().height);
  const compact = () => isMobile && availableHeight() < 440;
  const fieldOnly = () => compact() && keyboardFrame().height > 0 && availableHeight() < 336;
  const inline = () => fieldOnly() && windowSize().width >= 540;
  const dialogHeight = () => Math.min(Math.max(0, availableHeight() - 8), inline() ? 112 : fieldOnly() ? 180 : compact() ? 336 : 440);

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

  const presets = (
    <RadioGroup axis="horizontal" accessibilityLabel="预设强调色"
      class={isMobile ? "w-full flex-wrap justify-center gap-0" : "max-w-full flex-wrap justify-end gap-0"}>
      {accentPresets.map(({ label, color }) => (
        <ColorChoice label={label} color={color} checked={accentPreference() === color}
          testID={`accent-preset-${color.slice(1)}`} onChange={() => setAccentPreference(color)} />
      ))}
    </RadioGroup>
  );

  const body = (
    <View class={compact() ? "gap-1 p-2" : "gap-4 p-4"}>
      <If when={!fieldOnly()}>
        <Text role="header" class="text-base font-semibold text-popover-foreground">自定义强调色</Text>
      </If>
      <ColorPicker value={hex()} onChange={draft.set} compact={compact()} fieldOnly={fieldOnly()}>
        <Text class="text-sm text-popover-foreground">{isMobile ? "色值" : "十六进制色值"}</Text>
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
  );

  return (
    <>
      <SettingsRow
        last={isMobile}
        compact={!isMobile}
        wrap={isMobile}
        class="py-2"
        title={
          <View class="flex-row flex-wrap items-center gap-2">
            <SettingsLabel title="强调色" hint={isMobile ? "用于按钮、选中项和高亮显示。" : "用于按钮、选中项和高亮显示。可跟随 Windows、选择预设或自定义颜色。"} />
            <If when={accentPreference() === "default"}>
              <Text class="text-xs text-muted-foreground">默认</Text>
            </If>
            <If when={custom()}>
              <View class="size-4 rounded-full border border-foreground/20" style={{ backgroundColor: currentAccentColor() }} />
              <Text class="font-mono text-xs text-muted-foreground">{currentAccentColor()}</Text>
            </If>
          </View>
        }
        control={isMobile ? (
          <View class="w-full gap-1">
            {presets}
            <View class="flex-row flex-wrap justify-end gap-2">
              <If when={systemAccentAvailable()}>
                <Button size="touch" label="系统颜色" testID="accent-system" selected={accentPreference() === "system"}
                  variant={accentPreference() === "system" ? "tinted" : "secondary"} onPress={() => setAccentPreference("system")} />
              </If>
              <Button size="touch" label="自定义颜色…" accessibilityLabel="自定义颜色" testID="accent-custom"
                selected={custom() || open()} variant={custom() || open() ? "tinted" : "secondary"} onPress={() => show(true)} />
            </View>
          </View>
        ) : (
          <View class="max-w-[75%] shrink flex-row flex-wrap items-center justify-end gap-1">
            <SettingsChoiceButton label="Windows 颜色" selected={accentPreference() === "windows"}
              testID="accent-windows" onPress={() => setAccentPreference("windows")} />
            {presets}
            <SettingsChoiceButton label="自定义颜色…" accessibilityLabel="自定义颜色" selected={custom() || open()}
              testID="accent-custom" onPress={() => show(true)} />
          </View>
        )}
      />
      <Dialog open={open()} testID="accent-dialog" accessibilityLabel="自定义强调色"
        class={`m-auto overflow-hidden rounded-(--radius-card) ${inline() ? "w-[640px] max-w-[92%] flex-row items-center" : isMobile ? "w-96 max-w-[92%]" : "w-96 max-w-full"}`}
        style={isMobile ? {
          height: dialogHeight(),
          marginTop: safeArea().top + (availableHeight() - dialogHeight()) / 2,
        } : undefined}
        onOpenChange={({ open }) => show(open)}>
        <If when={isMobile} else={body}>
          <Scroll class="min-h-0 min-w-0 flex-1 self-stretch">{body}</Scroll>
        </If>
        <View class={inline() ? "shrink-0 flex-row gap-1 pr-2" : `${dialogFooterClass} ${isMobile ? "shrink-0 p-2" : "py-3"}`}>
          <Button variant="ghost" size={isMobile ? "touch" : "sm"} label="恢复默认" testID="accent-reset" onPress={() => apply("default")} />
          <If when={!inline()}><View class="flex-1" /></If>
          <Button size={isMobile ? "touch" : "sm"} label="取消" testID="accent-cancel" onPress={() => show(false)} />
          <Button variant="commit" size={isMobile ? "touch" : "sm"} label="应用" testID="accent-apply" onPress={() => apply(hex())} />
        </View>
      </Dialog>
    </>
  );
}
