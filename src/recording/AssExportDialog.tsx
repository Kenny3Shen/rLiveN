import { cleanup, effect, reduceMotion, Scroll, signal, Text, View } from "nsh";
import type { JSX } from "nsh";
import { Dialog, Input, Radio, RadioGroup, Switch } from "nsh/base";
import type { ScrollbarTheme } from "nsh/base";
import { Recording, type NativeAssPreferences, type NativeRecordingItem } from "rlive-native";
import { SettingsSectionFrame, settingsSwitchStyle } from "../settings/SettingsSectionFrame";
import { Button, Icon, LoadingIndicator } from "../ui";
import { recordingMessage } from "./recordingController";

type AssOverflowPolicy = NativeAssPreferences["overflowPolicy"];

const overflowOptions: readonly { value: AssOverflowPolicy; label: string }[] = [
  { value: "delay", label: "延迟" },
  { value: "drop", label: "丢弃" },
  { value: "overlap", label: "重叠" },
];

const assScrollbar: ScrollbarTheme = {
  mode: "hover",
  vertical: {
    class: "absolute inset-y-0 right-0 w-2.5 px-0.5",
    thumbClass: "rounded-full bg-muted-foreground/40",
  },
};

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
  const loading = signal(false);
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
    if (loading()) return;
    loading.set(true);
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
    } finally {
      if (!disposed) loading.set(false);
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

  function resetDefaults() {
    if (!draft() || busy()) return;
    applyPreferences(Recording.defaultAssPreferences());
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
      class="absolute left-1/2 top-1/2 flex-col h-[540px] max-h-[92%] w-[680px] max-w-[92%] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[16.8px] border border-border bg-popover shadow-lg"
      closeOnBackdropPress={false}
      closeOnEscape={!busy()}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <View class="shrink-0 gap-0.5 border-b border-border-subtle bg-muted/20 px-4 py-3">
        <Text role="header" accessibilityLevel={2} class="text-base font-semibold text-foreground">
          导出 ASS 弹幕字幕
        </Text>
        <Text class="truncate text-xs text-muted-foreground">{props.item.title}</Text>
      </View>

      <If when={draft()}>
        {(current) => (
          <Scroll
            testID="recording-ass-scroll"
            class="min-h-0 flex-1"
            contentClass="gap-3 p-4"
            scrollbar={assScrollbar}
            scrollbarInset={{ top: 8, bottom: 8 }}
          >
            <SettingsSectionFrame
              testID="recording-ass-canvas"
              title="画布与文字"
              hint="分辨率应与录像画布一致，播放器按此缩放字幕坐标。字体名称需为系统已安装字体；找不到时使用字体回退。字号与描边按 ASS 画布像素计算。"
            >
              <View class="gap-3 p-4">
                <View class="flex-row flex-wrap gap-3">
                  <Field class="w-[300px]" label="视频分辨率">
                    <View role="group" accessibilityLabel="ASS 视频分辨率" class="flex-row items-center gap-2">
                      <AssNumberField
                        label="宽"
                        value={() => current().resolutionWidth}
                        min={320}
                        max={7680}
                        unit="px"
                        onChange={(resolutionWidth) => update({ resolutionWidth })}
                      />
                      <Text class="text-sm text-muted-foreground">×</Text>
                      <AssNumberField
                        label="高"
                        value={() => current().resolutionHeight}
                        min={240}
                        max={4320}
                        unit="px"
                        onChange={(resolutionHeight) => update({ resolutionHeight })}
                      />
                    </View>
                  </Field>

                  <Field class="w-[300px]" label="弹幕字体">
                    <Input
                      testID="recording-ass-font-name"
                      value={current().fontName}
                      maxLength={80}
                      accessibilityLabel="ASS 弹幕字体"
                      accessibilityHint="填写系统已安装的字体名称，外部播放器找不到时会使用字体回退。"
                      placeholder="例如 Microsoft YaHei"
                      onChange={({ value }) => update({ fontName: value })}
                      class={`${inputClass} w-full`}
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
                </View>
                <SwitchRow
                  class="w-full"
                  title="字体加粗"
                  checked={current().bold}
                  onChange={(bold) => update({ bold })}
                  testID="recording-ass-bold"
                />
              </View>
            </SettingsSectionFrame>

            <SettingsSectionFrame
              testID="recording-ass-layout"
              title="弹幕排版"
              hint="轨道容量由显示区域、字号和滚动时间决定。排满时可延迟、丢弃或允许重叠；延迟策略还可限制最长等待时间。"
            >
              <View class="gap-3 p-4">
                <View class="flex-row flex-wrap gap-3">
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

                <Field class="w-full" label="轨道排满时">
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
              </View>
            </SettingsSectionFrame>

            <SettingsSectionFrame
              testID="recording-ass-filter"
              title="过滤"
              hint="过滤只影响导出的 ASS 文件，不改变应用内弹幕显示。正则表达式开启后，屏蔽关键词的每一行都会作为独立 Rust 正则表达式编译。"
            >
              <View class="gap-3 p-4">
                <View class="flex-row flex-wrap gap-3">
                  <SwitchRow
                    class="w-[194px]"
                    title="过滤礼物消息"
                    checked={current().filterGifts}
                    onChange={(filterGifts) => update({ filterGifts })}
                    testID="recording-ass-filter-gifts"
                  />
                  <SwitchRow
                    class="w-[194px]"
                    title="显示醒目留言"
                    checked={current().showSuperChat}
                    onChange={(showSuperChat) => update({ showSuperChat })}
                    testID="recording-ass-super-chat"
                  />
                  <SwitchRow
                    class="w-[194px]"
                    title="正则表达式匹配"
                    checked={current().shieldRegex}
                    onChange={(shieldRegex) => update({ shieldRegex })}
                    testID="recording-ass-shield-regex"
                  />
                </View>

                <Field class="w-full" label="屏蔽关键词（每行一条）">
                  <Input
                    testID="recording-ass-shield-rules"
                    value={shieldDraft()}
                    multiline
                    accessibilityLabel="ASS 屏蔽关键词"
                    accessibilityHint="每行一条，连续空行会被忽略；最多 100 条，每条最多 200 个字符。"
                    placeholder="广告\n联系方式"
                    onChange={({ value }) => {
                      shieldDraft.set(value);
                      error.set(null);
                    }}
                    class={`${inputClass} min-h-24 w-full items-start py-2`}
                  />
                </Field>
              </View>
            </SettingsSectionFrame>
          </Scroll>
        )}
      </If>

      <If when={!draft()}>
        <View
          testID="recording-ass-load-state"
          class="min-h-0 flex-1 items-center justify-center gap-3 px-6 py-8"
        >
          <If when={loading()}>
            <LoadingIndicator testID="recording-ass-loading" label="正在读取 ASS 导出样式" size={18} tone="muted" />
            <Text class="text-sm text-muted-foreground">正在读取导出样式…</Text>
          </If>
          <If when={!loading() && loadError()}>
            {(message) => (
              <>
                <Icon name="circle-alert" size={20} tone="destructive" />
                <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-foreground">
                  无法读取导出样式
                </Text>
                <Text
                  testID="recording-ass-load-error"
                  role="alert"
                  accessibilityLiveRegion="polite"
                  class="max-w-[420px] text-center text-sm leading-5 text-destructive"
                >
                  {message()}
                </Text>
                <Button
                  label="重试读取"
                  size="sm"
                  testID="recording-ass-retry"
                  onPress={() => void load()}
                />
              </>
            )}
          </If>
        </View>
      </If>

      <If when={error()}>
        {(message) => (
          <View class="shrink-0 flex-row items-start gap-2 border-t border-destructive/25 bg-destructive/10 px-4 py-2.5">
            <Icon name="circle-alert" size={14} tone="destructive" class="mt-0.5" />
            <Text
              role="alert"
              accessibilityLiveRegion="polite"
              class="min-w-0 flex-1 text-sm leading-5 text-destructive"
            >
              {message()}
            </Text>
          </View>
        )}
      </If>

      <View class="shrink-0 flex-row items-center justify-between gap-3 border-t border-border bg-muted/30 px-4 py-3">
        <Button
          size="sm"
          variant="ghost"
          accessibilityLabel="恢复 ASS 导出默认样式"
          disabled={!draft() || Boolean(busy())}
          testID="recording-ass-reset"
          onPress={resetDefaults}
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

function Field(props: { label: string; children: JSX.Element; class?: string }) {
  return (
    <View class={`${props.class ?? "w-[300px]"} gap-1.5`}>
      <Text class="text-sm font-medium text-foreground">{props.label}</Text>
      {props.children}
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
    <View class="w-[136px] gap-1.5">
      <Text class="text-sm font-medium text-foreground">{props.label}</Text>
      <View class="h-8 flex-row items-center rounded-(--radius) border border-input bg-background px-2.5 focus-within:ring-2 focus-within:ring-ring">
        <Input
          value={text()}
          accessibilityLabel={`ASS ${props.label}`}
          accessibilityHint={`${props.min} 至 ${props.max} ${props.unit}${props.step ? `，步进 ${props.step}` : ""}`}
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
    </View>
  );
}

function SwitchRow(props: {
  title: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  testID: string;
  class?: string;
}) {
  return (
    <View
      class={`${props.class ?? "w-[300px]"} min-h-10 flex-row items-center justify-between gap-3 rounded-(--radius) border border-border-subtle bg-background/60 px-3 py-2`}
    >
      <View class="min-w-0 flex-1">
        <Text class="text-sm font-medium text-foreground">{props.title}</Text>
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
