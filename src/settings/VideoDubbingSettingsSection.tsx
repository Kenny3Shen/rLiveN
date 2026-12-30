import { resource, signal, Text, View } from "nsh";
import type { VideoDubbingPreferences } from "rlive-native";
import { Button, Switch, useFeedback } from "../ui";
import { PreferenceSelect } from "./PreferenceSelect";
import { loadDubbingPreferences, saveDubbingPreferences } from "./videoDubbingPreferences";
import { SettingsLabel, SettingsRow, SettingsSectionFrame, settingsSwitchStyle } from "./SettingsSectionFrame";
import { SettingsSlider } from "./SettingsSlider";

const MODELS = [
  { value: "qwen3-tts-0.6b", title: "Qwen3-TTS Base 0.6B" },
  { value: "qwen3-tts-1.7b", title: "Qwen3-TTS Base 1.7B" },
];
const PROVIDERS = [
  { value: "auto", title: "自动" },
  { value: "cpu", title: "CPU" },
  { value: "cuda", title: "CUDA" },
];
const VOICES = [
  { value: "serena", title: "Serena（女）" },
  { value: "vivian", title: "Vivian（女）" },
  { value: "uncle_fu", title: "Uncle Fu（男）" },
  { value: "dylan", title: "Dylan（男）" },
  { value: "eric", title: "Eric（男）" },
  { value: "ryan", title: "Ryan（男）" },
  { value: "aiden", title: "Aiden（男）" },
  { value: "ono_anna", title: "Ono Anna（女）" },
  { value: "sohee", title: "Sohee（女）" },
];
const VOICE_CLONE_HINT = "开启后，所有配音语言都从当前进度附近提取视频原声，仅本次配音有效。请只使用本人或获授权的声音。首次使用可能需下载约 168 MB 的识别模型。";

function samePreferences(left: VideoDubbingPreferences, right: VideoDubbingPreferences) {
  return left.model === right.model
    && left.provider === right.provider
    && left.voiceClone === right.voiceClone
    && left.voice === right.voice
    && left.volume === right.volume
    && left.originalVolume === right.originalVolume
    && left.autoTranslate === right.autoTranslate;
}

export function VideoDubbingSettingsSection(props: { compact?: boolean }) {
  const loaded = resource(() => loadDubbingPreferences());
  const draft = signal<VideoDubbingPreferences | null>(null);
  const saving = signal(false);
  const notify = useFeedback("settings-dubbing-save");

  const loading = () => ["unresolved", "pending", "refreshing"].includes(loaded.state());
  const loadError = () => loaded.state() === "errored";
  const baseline = () => loaded.state() === "ready" ? loaded() ?? null : null;
  const current = () => draft() ?? baseline();

  function update(patch: Partial<VideoDubbingPreferences>, persist = true) {
    if (saving()) return;
    const value = current();
    const base = baseline();
    if (!value || !base) return;
    const next = { ...value, ...patch };
    if (samePreferences(base, next)) {
      draft.set(null);
      notify(null);
      return;
    }
    draft.set(next);
    notify(null);
    if (persist) void save(next);
  }

  async function save(value: VideoDubbingPreferences) {
    const base = baseline();
    if (!base || saving() || samePreferences(base, value)) return;
    saving.set(true);
    notify(null);
    try {
      const saved = await saveDubbingPreferences(value);
      loaded.mutate(saved);
    } catch {
      notify({
        kind: "error",
        retryLabel: "重试保存配音设置",
        retry: () => void save(value),
        text: "配音设置保存失败，请重试。",
      });
    } finally {
      draft.set(null);
      saving.set(false);
    }
  }

  function retryLoad() {
    draft.set(null);
    notify(null);
    void loaded.refetch();
  }

  return (
    <SettingsSectionFrame title="AI 配音" compact={props.compact} testID="settings-dubbing">
      <If when={loading()}>
        <SettingsRow title="正在读取配音设置" compact={props.compact} testID="settings-dubbing-loading" last />
      </If>
      <If when={loadError()}>
        <View testID="settings-dubbing-load-error" class="gap-3 px-4 py-3">
          <Text class="text-sm font-medium leading-5 text-foreground">配音设置读取失败</Text>
          <Button label="重试" size="sm" accessibilityLabel="重试读取配音设置" testID="settings-dubbing-load-retry" onPress={retryLoad} />
        </View>
      </If>
      <If when={current()}>
        {(preferences) => (
          <View class="flex-col">
            <SettingsRow
              compact={props.compact}
              testID="settings-dubbing-model-row"
              title={<SettingsLabel compact={props.compact} title="TTS模型" />}
              control={<PreferenceSelect wide label="TTS模型" testID="settings-dubbing-model" items={MODELS} value={preferences().model} disabled={saving()} compact={props.compact} onChange={(model) => update({ model })} />}
            />
            <SettingsRow
              compact={props.compact}
              testID="settings-dubbing-provider-row"
              title={<SettingsLabel compact={props.compact} title="推理后端" />}
              control={<PreferenceSelect label="推理后端" testID="settings-dubbing-provider" items={PROVIDERS} value={preferences().provider} disabled={saving()} compact={props.compact} onChange={(provider) => update({ provider })} />}
            />
            <SettingsRow
              compact={props.compact}
              testID="settings-dubbing-clone-row"
              title={<SettingsLabel compact={props.compact} title="音色克隆" hint={VOICE_CLONE_HINT} />}
              control={<Switch testID="settings-dubbing-clone" checked={preferences().voiceClone} disabled={saving()} accessibilityLabel="音色克隆" accessibilityDescription="用当前视频原声替代预设音色" {...settingsSwitchStyle} onChange={({ checked }) => update({ voiceClone: checked })} />}
            />
            <SettingsRow
              compact={props.compact}
              testID="settings-dubbing-voice-row"
              title={<SettingsLabel compact={props.compact} title="配音音色" hint="所有配音语言共用此音色。首次使用时只下载所选音色，之后在本机复用。" />}
              control={<PreferenceSelect label="配音音色" testID="settings-dubbing-voice" items={VOICES} value={preferences().voice} disabled={saving() || preferences().voiceClone} onChange={(voice) => update({ voice })} />}
            />
            <SettingsRow
              compact={props.compact}
              testID="settings-dubbing-volume-row"
              title={<SettingsLabel compact={props.compact} title="配音音量" />}
              control={<SettingsSlider testID="settings-dubbing-volume" compact={props.compact} label="配音音量" value={preferences().volume} displayValue={`${preferences().volume}%`} min={0} max={100} disabled={saving()} onPreview={(volume) => update({ volume }, false)} onCommit={(volume) => update({ volume })} />}
            />
            <SettingsRow
              compact={props.compact}
              testID="settings-dubbing-original-row"
              title={<SettingsLabel compact={props.compact} title="朗读时原声音量" />}
              control={<SettingsSlider testID="settings-dubbing-original" compact={props.compact} label="朗读时原声音量" value={preferences().originalVolume} displayValue={`${preferences().originalVolume}%`} min={0} max={100} disabled={saving()} onPreview={(originalVolume) => update({ originalVolume }, false)} onCommit={(originalVolume) => update({ originalVolume })} />}
            />
            <SettingsRow
              compact={props.compact}
              last
              testID="settings-dubbing-translate-row"
              title={<SettingsLabel compact={props.compact} title="自动翻译字幕" hint="目标语言字幕缺失时，会把字幕文本发送给 Google 翻译。关闭后仅朗读与配音语言一致的字幕。" />}
              control={<Switch testID="settings-dubbing-translate" checked={preferences().autoTranslate} disabled={saving()} accessibilityLabel="自动翻译字幕" accessibilityDescription={preferences().autoTranslate ? "缺少目标语言字幕时使用 Google 翻译" : "不自动翻译字幕"} {...settingsSwitchStyle} onChange={({ checked }) => update({ autoTranslate: checked })} />}
            />
          </View>
        )}
      </If>
    </SettingsSectionFrame>
  );
}
