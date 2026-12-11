import { computed, effect, resource, signal, Text, View } from "nsh";
import type { QualityLevel } from "../shared/types/player";
import { Button } from "../ui";
import { qualitySettingsApi } from "./native";
import { normalizeQualityLevel, qualityLevelLabel } from "./qualitySettings";
import { SettingsChoiceButton } from "./SettingsChoiceButton";
import { SettingsRow, SettingsSectionFrame } from "./SettingsSectionFrame";

type Feedback = {
  kind: "success" | "error";
  text: string;
};

export function QualitySettingsSection(props: { compact?: boolean } = {}) {
  const loaded = resource(async () => await qualitySettingsApi.load());
  const selected = signal<QualityLevel>("high");
  const saving = signal(false);
  const feedback = signal<Feedback | null>(null);
  const retryable = signal<QualityLevel | null>(null);

  const loading = computed(
    () =>
      loaded() === undefined && (loaded.state() === "unresolved" || loaded.state() === "pending"),
  );
  const loadError = computed(() => loaded() === undefined && loaded.state() === "errored");

  let synced: QualityLevel | null = null;
  let savingRequest = false;

  effect(() => {
    const current = loaded();
    if (current === undefined) return;
    const next = normalizeQualityLevel(current);
    if (synced === next) return;
    synced = next;
    selected.set(next);
    retryable.set(null);
    feedback.set(null);
  });

  async function saveQuality(level: QualityLevel) {
    if (savingRequest || saving() || loading() || loadError()) return;
    if (selected() === level && retryable() === null) return;

    savingRequest = true;
    saving.set(true);
    retryable.set(null);
    feedback.set(null);
    try {
      const returned = normalizeQualityLevel(await qualitySettingsApi.save(level));
      selected.set(returned);
      if (!props.compact) feedback.set({ kind: "success", text: "优先清晰度已保存" });
    } catch {
      retryable.set(level);
      feedback.set({ kind: "error", text: "优先清晰度保存失败，请重试。" });
    } finally {
      savingRequest = false;
      saving.set(false);
    }
  }

  function retrySave() {
    const level = retryable();
    if (level) void saveQuality(level);
  }

  return (
    <SettingsSectionFrame title="播放质量" testID="settings-quality">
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
                accessibilityLabel={`优先清晰度：${qualityLevelLabel("high")}`}
                testID="settings-quality-high"
                onPress={() => void saveQuality("high")}
              />
              <SettingsChoiceButton
                label={qualityLevelLabel("mid")}
                selected={selected() === "mid"}
                disabled={saving()}
                accessibilityLabel={`优先清晰度：${qualityLevelLabel("mid")}`}
                testID="settings-quality-mid"
                onPress={() => void saveQuality("mid")}
              />
              <SettingsChoiceButton
                label={qualityLevelLabel("low")}
                selected={selected() === "low"}
                disabled={saving()}
                accessibilityLabel={`优先清晰度：${qualityLevelLabel("low")}`}
                testID="settings-quality-low"
                onPress={() => void saveQuality("low")}
              />
            </View>
          }
        />

        <If when={feedback()}>
          {(current) => (
            <View class="flex-row items-center gap-3 px-4 pb-3">
              <Text
                testID={
                  current().kind === "success"
                    ? "settings-quality-save-success"
                    : "settings-quality-save-error"
                }
                role={current().kind === "error" ? "alert" : undefined}
                accessibilityLiveRegion="polite"
                accessibilityLabel={current().text}
                class={
                  current().kind === "error"
                    ? "min-w-0 flex-1 text-sm text-destructive"
                    : "min-w-0 flex-1 text-sm text-primary"
                }
              >
                {current().text}
              </Text>
              <If when={retryable()}>
                <Button
                  label="重试"
                  size="sm"
                  disabled={saving()}
                  accessibilityLabel="重试保存优先清晰度"
                  testID="settings-quality-save-retry"
                  onPress={retrySave}
                />
              </If>
            </View>
          )}
        </If>
      </If>
    </SettingsSectionFrame>
  );
}
