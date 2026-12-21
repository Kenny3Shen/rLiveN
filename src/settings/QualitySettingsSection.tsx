import { computed, resource, signal, View } from "nsh";
import type { QualityLevel } from "../shared/types/player";
import { Button, useFeedback } from "../ui";
import { qualitySettingsApi } from "./native";
import { normalizeQualityLevel, qualityLevelLabel } from "./qualitySettings";
import { SettingsChoiceButton } from "./SettingsChoiceButton";
import { SettingsRow, SettingsSectionFrame } from "./SettingsSectionFrame";

export function QualitySettingsSection(props: { compact?: boolean } = {}) {
  const loaded = resource(async () => await qualitySettingsApi.load());
  const selected = () => normalizeQualityLevel(loaded() ?? "high");
  const saving = signal(false);
  const notify = useFeedback("settings-quality-save");

  const loading = computed(
    () =>
      loaded() === undefined && (loaded.state() === "unresolved" || loaded.state() === "pending"),
  );
  const loadError = computed(() => loaded() === undefined && loaded.state() === "errored");

  let savingRequest = false;

  async function saveQuality(level: QualityLevel) {
    if (savingRequest || saving() || loading() || loadError()) return;
    if (selected() === level) return;

    savingRequest = true;
    saving.set(true);
    notify(null);
    try {
      const returned = normalizeQualityLevel(await qualitySettingsApi.save(level));
      loaded.mutate(returned);
      if (!props.compact) notify({ kind: "success", text: "优先清晰度已保存" });
    } catch {
      notify({
        kind: "error",
        text: "优先清晰度保存失败，请重试。",
        retryLabel: "重试保存优先清晰度",
        retry: () => void saveQuality(level),
      });
    } finally {
      savingRequest = false;
      saving.set(false);
    }
  }

  return (
    <SettingsSectionFrame title="播放质量" compact={props.compact} testID="settings-quality">
      <If when={loading()}>
        <SettingsRow
          title="正在读取播放质量设置"
          testID="settings-quality-loading"
          last
          compact={props.compact}
        />
      </If>

      <If when={loadError()}>
        <SettingsRow
          testID="settings-quality-load-error"
          title="播放质量读取失败"
          last
          compact={props.compact}
          control={
            <Button
              label="重试"
              size="sm"
              accessibilityLabel="重试读取播放质量设置"
              testID="settings-quality-load-retry"
              onPress={() => void loaded.refetch()}
            />
          }
        />
      </If>

      <If when={!loading() && !loadError()}>
        <SettingsRow
          testID="settings-quality-row"
          title="优先清晰度"
          last
          compact={props.compact}
          control={
            <View class="flex-row items-center gap-1">
              <SettingsChoiceButton
                label={qualityLevelLabel("high")}
                selected={selected() === "high"}
                disabled={saving()}
                compact={props.compact}
                accessibilityLabel={`优先清晰度：${qualityLevelLabel("high")}`}
                testID="settings-quality-high"
                onPress={() => void saveQuality("high")}
              />
              <SettingsChoiceButton
                label={qualityLevelLabel("mid")}
                selected={selected() === "mid"}
                disabled={saving()}
                compact={props.compact}
                accessibilityLabel={`优先清晰度：${qualityLevelLabel("mid")}`}
                testID="settings-quality-mid"
                onPress={() => void saveQuality("mid")}
              />
              <SettingsChoiceButton
                label={qualityLevelLabel("low")}
                selected={selected() === "low"}
                disabled={saving()}
                compact={props.compact}
                accessibilityLabel={`优先清晰度：${qualityLevelLabel("low")}`}
                testID="settings-quality-low"
                onPress={() => void saveQuality("low")}
              />
            </View>
          }
        />
      </If>
    </SettingsSectionFrame>
  );
}
