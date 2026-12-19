import { computed, resource, signal, Text, View } from "nsh";
import { Settings, type LiveCaptionPreferences } from "rlive-native";
import { updateLiveCaptionPreferences } from "../live/liveCaptionPreferences";
import { Button, Icon, Select, Switch } from "../ui";
import { colorMotion } from "../ui/motion";
import { isMobile } from "../shell/device";
import { CaptionHotwordsSetting } from "./CaptionHotwordsSetting";
import {
  SettingsLabel,
  SettingsRow,
  SettingsSectionFrame,
  settingsSwitchStyle,
} from "./SettingsSectionFrame";
import { SettingsSlider } from "./SettingsSlider";

type Feedback = {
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
  `${isMobile ? "min-h-12 text-base" : "text-sm"} rounded-sm px-2.5 py-2 text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium`;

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
        <View class={`${isMobile ? "min-h-12 min-w-36 max-w-full flex-1 text-base" : "h-8 w-40 text-sm"} flex-row items-center gap-2 rounded-(--radius) border border-input bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 ${colorMotion}`}>
          <Text class="min-w-0 flex-1 truncate text-foreground">{title()}</Text>
          <Icon name="chevron-down" size={isMobile ? 18 : 14} tone="muted" />
        </View>
      }
    />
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

  function update(patch: Partial<LiveCaptionPreferences>, persist = true) {
    if (saving()) return;
    const value = current();
    const base = baseline();
    if (!value || !base) return;
    const next = { ...value, ...patch };
    if (samePreferences(base, next)) {
      draft.set(null);
      feedback.set(null);
      return;
    }
    draft.set(next);
    feedback.set(null);
    if (persist) void save(next);
  }

  async function save(value = current()) {
    const base = baseline();
    if (!value || !base || saving() || loading() || loadError() || samePreferences(base, value)) return;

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
      feedback.set(null);
    } catch {
      feedback.set({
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

            <CaptionHotwordsSetting
              compact={props.compact}
              entries={preferences().hotwords}
              supported={preferences().model !== "xasr"}
              saving={saving()}
              onChange={(hotwords) => update({ hotwords })}
              onDialogOpenChange={props.onDialogOpenChange}
            />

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
                  onPreview={(tenths) => update({ windowSeconds: tenths / 10 }, false)}
                  onCommit={(tenths) => update({ windowSeconds: tenths / 10 })}
                />
              }
            />

            <SettingsRow
              compact={props.compact}
              testID="settings-live-captions-font-size-row"
              last={feedback() === null}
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
                  onPreview={(fontSize) => update({ fontSize }, false)}
                  onCommit={(fontSize) => update({ fontSize })}
                />
              }
            />

            <If when={feedback()}>
              {(currentFeedback) => (
                <View class="flex-row items-center gap-3 px-4 pb-3">
                  <Text
                    testID="settings-live-captions-save-error"
                    role="alert"
                    accessibilityLiveRegion="polite"
                    class="min-w-0 flex-1 text-sm leading-[21px] text-destructive"
                  >
                    {currentFeedback().text}
                  </Text>
                  <Button
                    label="重试"
                    size="sm"
                    disabled={saving()}
                    accessibilityLabel="重试保存语音字幕设置"
                    testID="settings-live-captions-save-retry"
                    onPress={() => void save()}
                  />
                </View>
              )}
            </If>
          </View>
        )}
      </If>
    </SettingsSectionFrame>
  );
}
