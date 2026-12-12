import { cleanup, computed, resource, signal, Text, View, type ViewRef } from "nsh";
import { Select, Switch } from "nsh/base";
import { Settings, type LiveCaptionPreferences } from "rlive-native";
import { updateLiveCaptionPreferences } from "../live/liveCaptionPreferences";
import { Button, Icon } from "../ui";
import { CaptionHotwordsSetting } from "./CaptionHotwordsSetting";
import { SettingsEntryListEditor, SettingsEntryListManageButton } from "./SettingsEntryListEditor";
import {
  SettingsLabel,
  SettingsRow,
  SettingsSectionFrame,
  settingsSwitchStyle,
} from "./SettingsSectionFrame";
import { SettingsSlider } from "./SettingsSlider";

type Feedback = {
  kind: "success" | "error";
  text: string;
};

type PreferenceSelectProps = {
  label: string;
  testID: string;
  items: { value: string; title: string }[];
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
};

const MODEL_ITEMS = [
  { value: "qwen3", title: "Qwen3-ASR" },
  { value: "xasr", title: "xASR" },
];
const PROVIDER_ITEMS = [
  { value: "auto", title: "自动" },
  { value: "cpu", title: "CPU" },
  { value: "cuda", title: "CUDA" },
];
const SELECT_POPUP_CLASS =
  "min-w-40 rounded-(--radius) border border-border bg-popover p-1 shadow-lg";
const SELECT_ITEM_CLASS =
  "rounded-sm px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium";

function intervalTenths(value: number): number {
  return Math.round(value * 10);
}

function samePreferences(left: LiveCaptionPreferences, right: LiveCaptionPreferences): boolean {
  return (
    left.model === right.model &&
    left.provider === right.provider &&
    left.vadEnabled === right.vadEnabled &&
    left.punctuationEnabled === right.punctuationEnabled &&
    left.speakerEnabled === right.speakerEnabled &&
    intervalTenths(left.windowSeconds) === intervalTenths(right.windowSeconds) &&
    left.fontSize === right.fontSize &&
    left.hotwords.length === right.hotwords.length &&
    left.hotwords.every((word: string, index: number) => word === right.hotwords[index])
  );
}

function PreferenceSelect(props: PreferenceSelectProps) {
  const title = () => props.items.find((item) => item.value === props.value)?.title ?? props.value;
  return (
    <Select
      items={props.items}
      value={props.value}
      onChange={({ value }) => {
        if (value !== null) props.onChange(value);
      }}
      disabled={props.disabled}
      accessibilityLabel={`${props.label}，当前 ${title()}`}
      testID={props.testID}
      offset={4}
      popupClass={SELECT_POPUP_CLASS}
      itemClass={SELECT_ITEM_CLASS}
      trigger={
        <View class="h-8 w-40 flex-row items-center gap-2 rounded-(--radius) border border-input bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40">
          <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{title()}</Text>
          <Icon name="chevron-down" size={14} tone="muted" />
        </View>
      }
    />
  );
}

function CompactCaptionHotwordsSetting(props: {
  entries: readonly string[];
  supported: boolean;
  saving: boolean;
  onChange: (entries: string[]) => void;
  onDialogOpenChange: (open: boolean) => void;
}) {
  const id = "settings-live-captions-hotwords";
  const open = signal(false);
  const disabled = () => props.saving || !props.supported;
  let manageButton: ViewRef | null = null;
  let focusTimer: ReturnType<typeof setTimeout> | undefined;

  function close() {
    if (!open()) return;
    open.set(false);
    props.onDialogOpenChange(false);
    focusTimer = setTimeout(() => {
      focusTimer = undefined;
      if (!open()) manageButton?.focus();
    }, 0);
  }

  cleanup(() => {
    clearTimeout(focusTimer);
    if (open()) props.onDialogOpenChange(false);
  });

  return (
    <>
      <SettingsRow
        compact
        testID={`${id}-row`}
        title="热词"
        hint="帮助识别专有名词；编辑后需保存字幕设置。xASR 不支持热词，切回 Qwen3-ASR 后可继续编辑。"
        status={props.supported ? `已添加 ${props.entries.length} / 100 条` : "xASR 不支持，词表会保留"}
        class="py-3"
        control={
          <SettingsEntryListManageButton
            id={id}
            title="热词"
            disabled={disabled()}
            viewRef={(view) => { manageButton = view; }}
            onPress={() => {
              if (disabled() || open()) return;
              clearTimeout(focusTimer);
              open.set(true);
              props.onDialogOpenChange(true);
            }}
          />
        }
      />
      <If when={open()}>
        <SettingsEntryListEditor
          id={id}
          config={{
            title: "热词",
            noun: "热词",
            insensitive: true,
            placeholder: "输入热词，回车添加",
            empty: "还没有热词。",
            entryMaxLength: 80,
            maxEntries: 100,
          }}
          entries={props.entries}
          saving={disabled()}
          onCommit={(entries) => {
            if (disabled()) return false;
            props.onChange(entries);
            return true;
          }}
          onClose={close}
        />
      </If>
    </>
  );
}

export function LiveCaptionSettingsSection(props: {
  compact?: boolean;
  onDialogOpenChange: (open: boolean) => void;
  onSaved?: (preferences: LiveCaptionPreferences) => void;
}) {
  const loaded = resource(() => Settings.getLiveCaptionPreferences());
  const draft = signal<LiveCaptionPreferences | null>(null);
  const saving = signal(false);
  const feedback = signal<Feedback | null>(null);

  const loading = computed(
    () =>
      loaded() === undefined && (loaded.state() === "unresolved" || loaded.state() === "pending"),
  );
  const loadError = computed(() => loaded() === undefined && loaded.state() === "errored");
  const baseline = () => loaded() ?? null;
  const current = () => draft() ?? baseline();
  const dirty = () => {
    const base = baseline();
    const next = current();
    return base !== null && next !== null && !samePreferences(base, next);
  };

  function update(patch: Partial<LiveCaptionPreferences>) {
    if (saving()) return;
    const value = current();
    const base = baseline();
    if (!value || !base) return;
    const next = { ...value, ...patch };
    draft.set(samePreferences(base, next) ? null : next);
    feedback.set(null);
  }

  async function save() {
    const value = current();
    if (!value || saving() || loading() || loadError() || !dirty()) return;

    saving.set(true);
    feedback.set(null);
    try {
      const saved = await updateLiveCaptionPreferences({
        model: value.model,
        provider: value.provider,
        vadEnabled: value.vadEnabled,
        punctuationEnabled: value.punctuationEnabled,
        speakerEnabled: value.speakerEnabled,
        hotwords: value.hotwords,
        windowSeconds: value.windowSeconds,
        fontSize: value.fontSize,
      });
      loaded.mutate(saved);
      draft.set(null);
      props.onSaved?.(saved);
      feedback.set({
        kind: "success",
        text: "语音字幕设置已保存。识别选项于下次开启字幕时生效。",
      });
    } catch {
      feedback.set({
        kind: "error",
        text: "语音字幕设置保存失败，草稿已保留，请重试。",
      });
    } finally {
      saving.set(false);
    }
  }

  function retryLoad() {
    draft.set(null);
    feedback.set(null);
    void loaded.refetch();
  }

  return (
    <SettingsSectionFrame title="语音字幕" testID="settings-live-captions">
      <If when={loading()}>
        <SettingsRow testID="settings-live-captions-loading" title="正在读取语音字幕设置" compact={props.compact} last />
      </If>

      <If when={loadError()}>
        <View testID="settings-live-captions-load-error" class="gap-3 px-4 py-3">
          <View class="gap-0.5">
            <Text class="text-sm font-medium leading-5 text-foreground">语音字幕设置读取失败</Text>
            <Text class="text-sm leading-[21px] text-muted-foreground">
              请确认本机设置可读后重试。
            </Text>
          </View>
          <Button
            label="重试"
            size="sm"
            accessibilityLabel="重试读取语音字幕设置"
            testID="settings-live-captions-load-retry"
            onPress={retryLoad}
          />
        </View>
      </If>

      <If when={current()}>
        {(preferences) => (
          <View class="flex-col">
            <SettingsRow
              compact={props.compact}
              testID="settings-live-captions-model-row"
              title={
                <SettingsLabel compact={props.compact} title="识别模型" hint="Qwen3-ASR 支持更多语言和热词；xASR 模型更小，适合中英混合语音。" />
              }
              control={
                <PreferenceSelect
                  label="识别模型"
                  testID="settings-live-captions-model"
                  items={MODEL_ITEMS}
                  value={preferences().model}
                  disabled={saving()}
                  onChange={(model) => update({ model })}
                />
              }
            />

            <SettingsRow
              compact={props.compact}
              testID="settings-live-captions-provider-row"
              title={
                <SettingsLabel
                  compact={props.compact}
                  title="推理后端"
                  hint="自动会优先尝试可用的硬件加速，不可用时回退 CPU。"
                />
              }
              control={
                <PreferenceSelect
                  label="推理后端"
                  testID="settings-live-captions-provider"
                  items={PROVIDER_ITEMS}
                  value={preferences().provider}
                  disabled={saving()}
                  onChange={(provider) => update({ provider })}
                />
              }
            />

            <SettingsRow
              compact={props.compact}
              testID="settings-live-captions-vad-row"
              title="VAD 分句"
              hint="根据语音停顿检测句子边界。"
              control={
                <Switch
                  testID="settings-live-captions-vad"
                  checked={preferences().vadEnabled}
                  disabled={saving()}
                  accessibilityLabel="VAD 分句"
                  accessibilityDescription={
                    preferences().vadEnabled ? "已根据静音切分语句" : "未根据静音切分语句"
                  }
                  {...settingsSwitchStyle}
                  onChange={({ checked }) => update({ vadEnabled: checked })}
                />
              }
            />

            <SettingsRow
              compact={props.compact}
              testID="settings-live-captions-punctuation-row"
              title="自动标点"
              hint="保留识别结果中的标点；关闭后去掉标点。"
              control={
                <Switch
                  testID="settings-live-captions-punctuation"
                  checked={preferences().punctuationEnabled}
                  disabled={saving()}
                  accessibilityLabel="自动标点"
                  accessibilityDescription={
                    preferences().punctuationEnabled ? "保留标点" : "去掉标点"
                  }
                  {...settingsSwitchStyle}
                  onChange={({ checked }) => update({ punctuationEnabled: checked })}
                />
              }
            />

            <SettingsRow
              compact={props.compact}
              testID="settings-live-captions-speaker-row"
              title="说话人区分"
              hint="在字幕前标记不同说话人。"
              control={
                <Switch
                  testID="settings-live-captions-speaker"
                  checked={preferences().speakerEnabled}
                  disabled={saving()}
                  accessibilityLabel="说话人区分"
                  accessibilityDescription={
                    preferences().speakerEnabled ? "已标记说话人" : "不标记说话人"
                  }
                  {...settingsSwitchStyle}
                  onChange={({ checked }) => update({ speakerEnabled: checked })}
                />
              }
            />

            <If when={props.compact} else={
              <CaptionHotwordsSetting
                entries={preferences().hotwords}
                supported={preferences().model !== "xasr"}
                saving={saving()}
                onChange={(hotwords) => update({ hotwords })}
                onDialogOpenChange={props.onDialogOpenChange}
              />
            }>
              <CompactCaptionHotwordsSetting
                entries={preferences().hotwords}
                supported={preferences().model !== "xasr"}
                saving={saving()}
                onChange={(hotwords) => update({ hotwords })}
                onDialogOpenChange={props.onDialogOpenChange}
              />
            </If>

            <SettingsRow
              compact={props.compact}
              testID="settings-live-captions-window-row"
              title={
                <SettingsLabel compact={props.compact} title="更新间隔" hint="音频分片的提交间隔；越短，字幕刷新越快。" />
              }
              control={
                <SettingsSlider
                  testID="settings-live-captions-window"
                  compact={props.compact}
                  label="更新间隔"
                  value={intervalTenths(preferences().windowSeconds)}
                  displayValue={`${(intervalTenths(preferences().windowSeconds) / 10).toFixed(1)} 秒`}
                  min={2}
                  max={10}
                  step={1}
                  disabled={saving()}
                  onPreview={(tenths) => update({ windowSeconds: tenths / 10 })}
                  onCommit={(tenths) => update({ windowSeconds: tenths / 10 })}
                />
              }
            />

            <SettingsRow
              compact={props.compact}
              testID="settings-live-captions-font-size-row"
              title={<SettingsLabel compact={props.compact} title="字幕字号" hint="播放器字幕文字的大小。" />}
              control={
                <SettingsSlider
                  testID="settings-live-captions-font-size"
                  compact={props.compact}
                  label="字幕字号"
                  value={preferences().fontSize}
                  displayValue={`${preferences().fontSize}px`}
                  min={12}
                  max={48}
                  step={1}
                  disabled={saving()}
                  onPreview={(fontSize) => update({ fontSize })}
                  onCommit={(fontSize) => update({ fontSize })}
                />
              }
            />

            <SettingsRow
              compact={props.compact}
              testID="settings-live-captions-save-row"
              title="保存字幕设置"
              hint="识别选项下次开启字幕时生效；保存不会下载模型或启动识别。"
              last={feedback() === null}
              control={
                <Button
                  label={saving() ? "保存中" : "保存"}
                  variant="primary"
                  size="sm"
                  loading={saving()}
                  disabled={!dirty()}
                  accessibilityLabel={saving() ? "正在保存语音字幕设置" : "保存语音字幕设置"}
                  testID="settings-live-captions-save"
                  onPress={() => void save()}
                />
              }
            />

            <If when={feedback()}>
              {(currentFeedback) => (
                <View class="px-4 pb-3">
                  <Text
                    testID={
                      currentFeedback().kind === "success"
                        ? "settings-live-captions-save-success"
                        : "settings-live-captions-save-error"
                    }
                    role={currentFeedback().kind === "error" ? "alert" : undefined}
                    accessibilityLiveRegion="polite"
                    class={
                      currentFeedback().kind === "error"
                        ? "text-sm leading-[21px] text-destructive"
                        : "text-sm leading-[21px] text-primary"
                    }
                  >
                    {currentFeedback().text}
                  </Text>
                </View>
              )}
            </If>
          </View>
        )}
      </If>
    </SettingsSectionFrame>
  );
}
