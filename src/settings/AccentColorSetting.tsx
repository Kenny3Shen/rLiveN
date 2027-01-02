import { effect, keyboardFrame, keymap, safeArea, Scroll, signal, Text, View, windowSize, type InputRef, type ViewRef } from "nsh";
import { isMobile } from "../shell/device";
import { Button, Dialog, IconButton, Input, RadioGroup, Sheet, useFeedback } from "../ui";
import { ColorChoice, ColorPicker } from "../ui/ColorPicker";
import { dialogFooterClass } from "../ui/styles";
import {
  accentPreference, accentPresets, accentWriteFailed, currentAccentColor, normalizeAccentHex, setAccentPreference,
  systemAccentAvailable,
} from "./accentColor";
import { SettingsChoiceButton } from "./SettingsChoiceButton";
import { SettingsLabel, SettingsRow } from "./SettingsSectionFrame";

type AccentPanel = "presets" | "custom" | null;

export function AccentColorSetting(props: { onDialogOpenChange: (open: boolean) => void }) {
  const panel = signal<AccentPanel>(null);
  const draft = signal("");
  const tried = signal(false);
  const error = signal<ViewRef | null>(null);
  let input: InputRef | undefined;
  const hex = () => normalizeAccentHex(draft());
  const invalid = () => tried() && !hex();
  const preset = () => accentPresets.find(option => option.color === accentPreference());
  const custom = () => accentPreference().startsWith("#") && !preset();
  const colorName = () => {
    if (accentPreference() === "system") return "系统颜色";
    if (accentPreference() === "default") return "默认";
    return preset()?.label ?? currentAccentColor();
  };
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

  effect(() => {
    if (panel() !== "presets") return;
    return keymap.bind({ left: () => stepPreset(-1), right: () => stepPreset(1) });
  });

  function stepPreset(direction: -1 | 1) {
    const index = accentPresets.findIndex(option => option.color === accentPreference());
    const start = index < 0 && direction < 0 ? 0 : index;
    const next = (start + direction + accentPresets.length) % accentPresets.length;
    setAccentPreference(accentPresets[next].color);
  }

  function show(next: AccentPanel) {
    if (next === "custom") {
      draft.set(currentAccentColor());
      tried.set(false);
    }
    panel.set(next);
    props.onDialogOpenChange(next !== null);
  }

  function apply(value: string | null) {
    if (!value) {
      tried.set(true);
      input?.focus();
      return;
    }
    setAccentPreference(value);
    show(null);
  }

  const customButton = (
    <SettingsChoiceButton label={isMobile ? "自定义…" : "自定义颜色…"} accessibilityLabel="自定义颜色"
      selected={custom() || panel() === "custom"} testID="accent-custom" onPress={() => show("custom")} />
  );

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
        class="py-2"
        title={isMobile ? "强调色" : (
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
        )}
        hint="用于按钮、选中项和高亮显示。"
        control={isMobile ? (
          <View class="shrink-0 flex-row items-center gap-1">
            <View class="mr-1 size-4 rounded-full border border-foreground/20" style={{ backgroundColor: currentAccentColor() }}
              accessible accessibilityLabel={"当前强调色：" + colorName()} />
            <SettingsChoiceButton label="预设…" accessibilityLabel="预设强调色" testID="accent-presets"
              selected={panel() === "presets" || !!preset() || accentPreference() === "system"} onPress={() => show("presets")} />
            {customButton}
          </View>
        ) : (
          <View class="max-w-[75%] shrink flex-row flex-wrap items-center justify-end gap-1">
            <SettingsChoiceButton label="Windows 颜色" selected={accentPreference() === "windows"}
              testID="accent-windows" onPress={() => setAccentPreference("windows")} />
            {presets}
            {customButton}
          </View>
        )}
      />
      <If when={isMobile}>
        <Sheet open={panel() === "presets"} closeOnSwipe grabber accessibilityLabel="预设强调色"
          onOpenChange={({ open }) => show(open ? "presets" : null)}>
          <View class="gap-2 px-4" style={{ paddingBottom: Math.max(16, safeArea().bottom) }}>
            <View class="flex-row items-center gap-2">
              <Text role="header" class="flex-1 text-base font-medium text-popover-foreground">预设强调色</Text>
              <Text class="text-sm text-muted-foreground">{colorName()}</Text>
              <IconButton icon="x" size="touchIcon" label="关闭预设强调色" onPress={() => show(null)} />
            </View>
            {presets}
            <If when={systemAccentAvailable()}>
              <View class="flex-row justify-end py-2">
                <SettingsChoiceButton label="系统颜色" testID="accent-system" selected={accentPreference() === "system"}
                  onPress={() => setAccentPreference("system")} />
              </View>
            </If>
          </View>
        </Sheet>
      </If>
      <Dialog open={panel() === "custom"} testID="accent-dialog" accessibilityLabel="自定义强调色"
        class={`m-auto overflow-hidden rounded-(--radius-card) ${inline() ? "w-[640px] max-w-[92%] flex-row items-center" : isMobile ? "w-96 max-w-[92%]" : "w-96 max-w-full"}`}
        style={isMobile ? {
          height: dialogHeight(),
          marginTop: safeArea().top + (availableHeight() - dialogHeight()) / 2,
        } : undefined}
        onOpenChange={({ open }) => show(open ? "custom" : null)}>
        <If when={isMobile} else={body}>
          <Scroll class="min-h-0 min-w-0 flex-1 self-stretch">{body}</Scroll>
        </If>
        <View class={inline() ? "shrink-0 flex-row gap-1 pr-2" : `${dialogFooterClass} ${isMobile ? "shrink-0 p-2" : "py-3"}`}>
          <Button variant="ghost" size={isMobile ? "touch" : "sm"} label="恢复默认" testID="accent-reset" onPress={() => apply("default")} />
          <If when={!inline()}><View class="flex-1" /></If>
          <Button size={isMobile ? "touch" : "sm"} label="取消" testID="accent-cancel" onPress={() => show(null)} />
          <Button variant="commit" size={isMobile ? "touch" : "sm"} label="应用" testID="accent-apply" onPress={() => apply(hex())} />
        </View>
      </Dialog>
    </>
  );
}
