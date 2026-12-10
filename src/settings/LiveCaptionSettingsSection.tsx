import { computed, resource, signal, Text, View } from "nsh";
import { Input, Select, Switch } from "nsh/base";
import { Settings, type LiveCaptionPreferences } from "rlive-native";
import { Button, Icon } from "../ui";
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
  "rounded-(--radius-sm) px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium";

function windowTenths(value: number): number {
  return Math.round(value * 10);
}

function samePreferences(left: LiveCaptionPreferences, right: LiveCaptionPreferences): boolean {
  return (
    left.model === right.model &&
    left.provider === right.provider &&
    left.vadEnabled === right.vadEnabled &&
    left.punctuationEnabled === right.punctuationEnabled &&
    left.speakerEnabled === right.speakerEnabled &&
    windowTenths(left.windowSeconds) === windowTenths(right.windowSeconds) &&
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

export function LiveCaptionSettingsSection() {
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

  function changeHotwords(value: string) {
    update({ hotwords: value.split(/\r?\n/) });
  }

  async function save() {
    const value = current();
    if (!value || saving() || loading() || loadError() || !dirty()) return;

    saving.set(true);
    feedback.set(null);
    try {
      const saved = await Settings.setLiveCaptionPreferences(value);
      loaded.mutate(saved);
      draft.set(null);
      feedback.set({
        kind: "success",
        text: "语音字幕设置已保存，于下一次开启直播字幕时生效。",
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
        <SettingsRow testID="settings-live-captions-loading" title="正在读取语音字幕设置" last />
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
              testID="settings-live-captions-model-row"
              title={
                <SettingsLabel title="识别模型" hint="Qwen3-ASR 覆盖面更广，xASR 体积更小。" />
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
              testID="settings-live-captions-provider-row"
              title={
                <SettingsLabel
                  title="计算后端"
                  hint="自动会优先尝试可用的硬件加速，不可用时回退 CPU。"
                />
              }
              control={
                <PreferenceSelect
                  label="计算后端"
                  testID="settings-live-captions-provider"
                  items={PROVIDER_ITEMS}
                  value={preferences().provider}
                  disabled={saving()}
                  onChange={(provider) => update({ provider })}
                />
              }
            />

            <SettingsRow
              testID="settings-live-captions-vad-row"
              title="分句（VAD）"
              description="根据静音切分语句，减少长停顿。"
              control={
                <Switch
                  testID="settings-live-captions-vad"
                  checked={preferences().vadEnabled}
                  disabled={saving()}
                  accessibilityLabel="分句（VAD）"
                  accessibilityDescription={
                    preferences().vadEnabled ? "已根据静音切分语句" : "未根据静音切分语句"
                  }
                  {...settingsSwitchStyle}
                  onChange={({ checked }) => update({ vadEnabled: checked })}
                />
              }
            />

            <SettingsRow
              testID="settings-live-captions-punctuation-row"
              title="自动标点"
              description="为识别结果补充标点。"
              control={
                <Switch
                  testID="settings-live-captions-punctuation"
                  checked={preferences().punctuationEnabled}
                  disabled={saving()}
                  accessibilityLabel="自动标点"
                  accessibilityDescription={
                    preferences().punctuationEnabled ? "已补充标点" : "不补充标点"
                  }
                  {...settingsSwitchStyle}
                  onChange={({ checked }) => update({ punctuationEnabled: checked })}
                />
              }
            />

            <SettingsRow
              testID="settings-live-captions-speaker-row"
              title="说话人区分"
              description="在字幕前标记不同说话人。"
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

            <View
              testID="settings-live-captions-hotwords-row"
              class="relative gap-2 border-b border-border-subtle px-4 py-3"
            >
              <SettingsLabel title="热词" hint="每行一个热词，用于引导专有名词识别。" />
              <Input
                testID="settings-live-captions-hotwords"
                value={preferences().hotwords.join("\n")}
                onChange={({ value }) => changeHotwords(value)}
                multiline
                readonly={saving() || preferences().model === "xasr"}
                autoCorrect={false}
                autoCapitalize="none"
                accessibilityLabel={
                  preferences().model === "xasr"
                    ? "语音字幕热词，xASR 不使用，当前内容会保留"
                    : "语音字幕热词，每行一个"
                }
                placeholder="每行输入一个热词"
                scrollbar
                class="min-h-20 w-full rounded-(--radius) border border-input bg-background px-2.5 py-2 text-sm leading-[21px] text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
              />
              <Text
                testID="settings-live-captions-hotwords-hint"
                class="text-sm leading-[21px] text-muted-foreground"
              >
                {preferences().model === "xasr"
                  ? "xASR 不使用热词，词条仍会保留；切换回 Qwen3-ASR 后可继续编辑。"
                  : "每行一个热词；保存时会去除空白项。"}
              </Text>
            </View>

            <SettingsRow
              testID="settings-live-captions-window-row"
              title={
                <SettingsLabel title="识别窗口" hint="较短窗口延迟更低，较长窗口上下文更完整。" />
              }
              control={
                <SettingsSlider
                  testID="settings-live-captions-window"
                  label="识别窗口"
                  value={windowTenths(preferences().windowSeconds)}
                  displayValue={`${(windowTenths(preferences().windowSeconds) / 10).toFixed(1)} 秒`}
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
              testID="settings-live-captions-font-size-row"
              title={<SettingsLabel title="字幕字号" hint="直播画面中字幕文字的大小。" />}
              control={
                <SettingsSlider
                  testID="settings-live-captions-font-size"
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
              testID="settings-live-captions-save-row"
              title="保存字幕设置"
              description="设置于下一次开启直播字幕时生效；保存不会立即下载模型或启动识别。"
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
