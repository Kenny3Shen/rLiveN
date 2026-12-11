import { cleanup, effect, reduceMotion, Scroll, signal, Text, View } from "nsh";
import type { JSX } from "nsh";
import { Dialog, Input, Radio, RadioGroup, Switch } from "nsh/base";
import { Recording, type NativeAssPreferences, type NativeRecordingItem } from "rlive-native";
import { settingsSwitchStyle } from "../settings/SettingsSectionFrame";
import { Button, Icon } from "../ui";
import { recordingMessage } from "./recordingController";

type AssOverflowPolicy = NativeAssPreferences["overflowPolicy"];

const overflowOptions: readonly { value: AssOverflowPolicy; label: string }[] = [
  { value: "delay", label: "延迟" },
  { value: "drop", label: "丢弃" },
  { value: "overlap", label: "重叠" },
];

/**
 * ASS 导出样式对话框。
 *
 * 设置由 Rust 保存到 `recording_ass`，因此「导出 ASS」始终读取同一份配置；
 * 对话框本身只持有本次编辑草稿，保存失败不会丢弃已输入内容。
 */
export function AssExportDialog(props: {
  item: NativeRecordingItem;
  notify: (message: string, error?: boolean) => void;
  onClose: () => void;
}) {
  const loaded = signal<NativeAssPreferences | null>(null);
  const loadError = signal<string | null>(null);
  const draft = signal<NativeAssPreferences | null>(null);
  const shieldDraft = signal("");
  const busy = signal<"save" | "export" | null>(null);
  const error = signal<string | null>(null);
  let initialized = false;
  let disposed = false;

  cleanup(() => {
    disposed = true;
  });

  function applyPreferences(value: NativeAssPreferences) {
    draft.set({
      ...value,
      shieldRules: [...value.shieldRules],
    });
    shieldDraft.set(value.shieldRules.join("\n"));
    error.set(null);
  }

  async function load() {
    loadError.set(null);
    try {
      const value = await Recording.assPreferences();
      if (disposed) return;
      loaded.set(value);
      if (!initialized) {
        initialized = true;
        applyPreferences(value);
      }
    } catch (reason) {
      if (disposed) return;
      loadError.set(recordingMessage(reason));
    }
  }

  void load();

  effect(() => {
    const current = loaded();
    if (current && !draft()) {
      initialized = true;
      applyPreferences(current);
    }
  });

  function update(patch: Partial<NativeAssPreferences>) {
    draft.update((current) => (current ? { ...current, ...patch } : current));
    error.set(null);
  }

  function shieldRulesFromDraft(): string[] {
    return shieldDraft()
      .split(/\r?\n/)
      .map((rule) => rule.trim())
      .filter(Boolean);
  }

  function currentPreferences(): NativeAssPreferences | null {
    const current = draft();
    return current ? { ...current, shieldRules: shieldRulesFromDraft() } : null;
  }

  function close() {
    if (busy()) return;
    props.onClose();
  }

  async function submit(exportAfterSave: boolean) {
    const current = currentPreferences();
    if (!current || busy()) return;
    busy.set(exportAfterSave ? "export" : "save");
    error.set(null);
    try {
      const saved = await Recording.saveAssPreferences(current);
      applyPreferences(saved);
      if (exportAfterSave) {
        await Recording.exportAss(props.item.id);
        props.notify("ASS 字幕已保存到录制目录");
      } else {
        props.notify("ASS 导出样式已保存");
      }
      busy.set(null);
      props.onClose();
    } catch (reason) {
      error.set(recordingMessage(reason));
      busy.set(null);
    }
  }

  return (
    <Dialog
      open
      testID="recording-ass-dialog"
      role="dialog"
      accessibilityLabel="ASS 导出样式"
      accessibilityDescription="设置录制弹幕导出为 ASS 字幕时的画布、字体、排版和过滤选项。"
      animation={reduceMotion() ? "none" : "fade"}
      backdropClass="bg-overlay backdrop-blur-xs"
      class="absolute left-1/2 top-1/2 w-[680px] max-w-full -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[16.8px] border border-border bg-popover shadow-lg"
      closeOnBackdropPress={false}
      closeOnEscape={!busy()}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <View class="gap-1 border-b border-border-subtle bg-muted/20 px-4 py-3">
        <Text role="header" accessibilityLevel={2} class="text-base font-semibold text-foreground">
          导出 ASS 弹幕字幕
        </Text>
        <Text class="truncate text-xs text-muted-foreground">{props.item.title}</Text>
      </View>

      <If when={loadError()}>
        {(message) => (
          <View class="items-start gap-3 p-4">
            <Text role="alert" class="text-sm text-destructive">
              样式读取失败：{message()}
            </Text>
            <Button label="重试" size="sm" onPress={() => void load()} />
          </View>
        )}
      </If>

      <If when={draft()}>
        {(current) => (
          <Scroll
            testID="recording-ass-scroll"
            class="max-h-[420px] min-h-0"
            contentClass="gap-4 px-4 py-4"
          >
            <View class="flex-row flex-wrap gap-3">
              <Field class="w-[316px]" label="视频分辨率" hint="与录像画布一致，播放器按此缩放字幕坐标。">
                <View class="flex-row items-center gap-2">
                  <AssNumberField
                    label="宽度"
                    value={() => current().resolutionWidth}
                    min={320}
                    max={7680}
                    unit="px"
                    onChange={(resolutionWidth) => update({ resolutionWidth })}
                  />
                  <Text class="text-sm text-muted-foreground">×</Text>
                  <AssNumberField
                    label="高度"
                    value={() => current().resolutionHeight}
                    min={240}
                    max={4320}
                    unit="px"
                    onChange={(resolutionHeight) => update({ resolutionHeight })}
                  />
                </View>
              </Field>

              <Field label="弹幕字体" hint="填写系统已安装的字体名称；播放器找不到时会回退。">
                <Input
                  testID="recording-ass-font-name"
                  value={current().fontName}
                  maxLength={80}
                  accessibilityLabel="ASS 弹幕字体"
                  onChange={({ value }) => update({ fontName: value })}
                  class={inputClass}
                />
              </Field>

              <AssNumberField
                label="字体大小"
                value={() => current().fontSize}
                min={8}
                max={160}
                unit="px"
                onChange={(fontSize) => update({ fontSize })}
              />
              <AssNumberField
                label="不透明度"
                value={() => current().opacityPercent}
                min={0}
                max={100}
                unit="%"
                onChange={(opacityPercent) => update({ opacityPercent })}
              />
              <AssNumberField
                label="描边宽度"
                value={() => current().outline}
                min={0}
                max={4}
                step={0.5}
                unit="px"
                onChange={(outline) => update({ outline })}
              />
              <AssNumberField
                label="阴影宽度"
                value={() => current().shadow}
                min={0}
                max={4}
                step={0.5}
                unit="px"
                onChange={(shadow) => update({ shadow })}
              />
              <AssNumberField
                label="滚动通过时间"
                value={() => current().scrollDurationSeconds}
                min={1}
                max={60}
                unit="秒"
                onChange={(scrollDurationSeconds) => update({ scrollDurationSeconds })}
              />
              <AssNumberField
                label="显示区域"
                value={() => current().displayAreaPercent}
                min={10}
                max={100}
                unit="%"
                onChange={(displayAreaPercent) => update({ displayAreaPercent })}
              />
              <AssNumberField
                label="重复合并窗口"
                value={() => current().mergeWindowSeconds}
                min={0}
                max={30}
                unit="秒"
                onChange={(mergeWindowSeconds) => update({ mergeWindowSeconds })}
              />
              <If when={current().overflowPolicy === "delay"}>
                <AssNumberField
                  label="最大延迟"
                  value={() => current().maxDelaySeconds}
                  min={0}
                  max={30}
                  unit="秒"
                  onChange={(maxDelaySeconds) => update({ maxDelaySeconds })}
                />
              </If>
            </View>

            <Field label="轨道排满时" hint="滚动轨道由显示区域、字号和滚动时间决定。">
              <RadioGroup axis="horizontal" accessibilityLabel="ASS 轨道排满策略" class="flex-row gap-2">
                <Each of={overflowOptions} key={(option) => option.value}>
                  {(option) => (
                    <Radio
                      checked={current().overflowPolicy === option().value}
                      onChange={() => update({ overflowPolicy: option().value })}
                      class="h-8 flex-1 items-center justify-center rounded-lg border border-border bg-background checked:border-primary checked:bg-primary/10 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Text class="text-xs font-medium text-foreground">{option().label}</Text>
                    </Radio>
                  )}
                </Each>
              </RadioGroup>
            </Field>

            <View class="flex-row flex-wrap gap-3">
              <SwitchRow
                title="字体加粗"
                description="在 ASS 样式中使用粗体字重。"
                checked={current().bold}
                onChange={(bold) => update({ bold })}
                testID="recording-ass-bold"
              />
              <SwitchRow
                title="过滤礼物消息"
                description="不把礼物消息转换为滚动弹幕。"
                checked={current().filterGifts}
                onChange={(filterGifts) => update({ filterGifts })}
                testID="recording-ass-filter-gifts"
              />
              <SwitchRow
                title="显示醒目留言"
                description="保留带 SC 标记的滚动弹幕。"
                checked={current().showSuperChat}
                onChange={(showSuperChat) => update({ showSuperChat })}
                testID="recording-ass-super-chat"
              />
              <SwitchRow
                title="正则表达式匹配"
                description="屏蔽关键词的每一行按 Rust 正则表达式编译。"
                checked={current().shieldRegex}
                onChange={(shieldRegex) => update({ shieldRegex })}
                testID="recording-ass-shield-regex"
              />
            </View>

            <Field label="屏蔽关键词" hint="每行一条；连续空行会被忽略。">
              <Input
                testID="recording-ass-shield-rules"
                value={shieldDraft()}
                multiline
                accessibilityLabel="ASS 屏蔽关键词"
                placeholder="广告\n联系方式"
                onChange={({ value }) => {
                  shieldDraft.set(value);
                  error.set(null);
                }}
                class={`${inputClass} min-h-24 items-start py-2`}
              />
            </Field>

            <If when={error()}>
              {(message) => (
                <Text role="alert" accessibilityLiveRegion="polite" class="text-sm text-destructive">
                  {message()}
                </Text>
              )}
            </If>
          </Scroll>
        )}
      </If>

      <View class="flex-row items-center justify-between gap-3 border-t border-border bg-muted/30 px-4 py-3">
        <Button
          size="sm"
          variant="ghost"
          accessibilityLabel="恢复 ASS 导出默认样式"
          disabled={Boolean(busy())}
          testID="recording-ass-reset"
          onPress={() => applyPreferences(Recording.defaultAssPreferences())}
        >
          <Icon name="refresh-cw" size={14} tone="foreground" />
          <Text class="text-sm font-medium text-foreground">恢复默认</Text>
        </Button>
        <View class="flex-row gap-2">
          <Button label="取消" size="sm" disabled={Boolean(busy())} onPress={close} />
          <Button
            label="保存"
            size="sm"
            variant="secondary"
            disabled={!draft() || Boolean(busy())}
            loading={busy() === "save"}
            testID="recording-ass-save"
            onPress={() => void submit(false)}
          />
          <Button
            label="保存并导出"
            size="sm"
            variant="primary"
            disabled={!draft() || Boolean(busy())}
            loading={busy() === "export"}
            testID="recording-ass-save-export"
            onPress={() => void submit(true)}
          />
        </View>
      </View>
    </Dialog>
  );
}

const inputClass =
  "h-8 rounded-(--radius) border border-input bg-background px-2.5 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring";

function Field(props: { label: string; hint?: string; children: JSX.Element; class?: string }) {
  return (
    <View class={`w-[300px] gap-1.5 ${props.class ?? ""}`}>
      <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      {props.children}
      <If when={props.hint}>
        <Text class="text-xs leading-4 text-muted-foreground">{props.hint}</Text>
      </If>
    </View>
  );
}

function AssNumberField(props: {
  label: string;
  value: () => number;
  min: number;
  max: number;
  step?: number;
  unit: string;
  onChange: (value: number) => void;
}) {
  const text = signal(String(props.value()));
  const focused = signal(false);

  effect(() => {
    const value = props.value();
    if (!focused()) text.set(String(value));
  });

  function normalize(value: number): number {
    const fallback = props.value();
    if (!Number.isFinite(value)) return fallback;
    const stepped = props.step && props.step > 0
      ? Math.round(value / props.step) * props.step
      : Math.round(value);
    return Math.min(props.max, Math.max(props.min, stepped));
  }

  function commit() {
    const next = normalize(Number(text().replace(",", ".")));
    text.set(String(next));
    props.onChange(next);
  }

  return (
    <View class="w-[140px] gap-1.5">
      <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      <View class="h-8 flex-row items-center rounded-(--radius) border border-input bg-background px-2.5 focus-within:ring-2 focus-within:ring-ring">
        <Input
          value={text()}
          accessibilityLabel={`ASS ${props.label}`}
          onFocus={() => focused.set(true)}
          onBlur={() => {
            focused.set(false);
            commit();
          }}
          onSubmit={commit}
          onChange={({ value }) => text.set(value)}
          class="min-w-0 flex-1 bg-transparent text-sm text-foreground"
        />
        <Text class="shrink-0 text-xs text-muted-foreground">{props.unit}</Text>
      </View>
      <Text class="text-xs text-muted-foreground">
        {props.min}–{props.max}
      </Text>
    </View>
  );
}

function SwitchRow(props: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  testID: string;
}) {
  return (
    <View class="w-[300px] flex-row items-center justify-between gap-3 rounded-(--radius) border border-border-subtle bg-background/60 px-3 py-2">
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class="text-sm font-medium text-foreground">{props.title}</Text>
        <Text class="text-xs leading-4 text-muted-foreground">{props.description}</Text>
      </View>
      <Switch
        {...settingsSwitchStyle}
        testID={props.testID}
        accessibilityLabel={props.title}
        checked={props.checked}
        onChange={({ checked }) => props.onChange(checked)}
      />
    </View>
  );
}
