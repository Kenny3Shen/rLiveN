import { computed, effect, resource, signal, Text, View } from "nsh";
import { Switch } from "nsh/base";
import { Button, Separator } from "../ui";
import {
  initializeLiveRoomPrefetchPreference,
  liveRoomPrefetchEnabled,
  liveRoomPrefetchPreferenceLoadError,
  liveRoomPrefetchPreferenceSaveError,
  liveRoomPrefetchPreferenceSaving,
  liveRoomPrefetchPreferenceState,
  reloadLiveRoomPrefetchPreference,
  retryLiveRoomPrefetchPreferenceSave,
  setLiveRoomPrefetchEnabled,
} from "./liveRoomPrefetchPreference";
import { roomCardPreviewSettingsApi } from "./native";
import {
  SettingsRow,
  SettingsSectionFrame,
  settingsSwitchStyle,
} from "./SettingsSectionFrame";

type Feedback = {
  kind: "success" | "error";
  text: string;
};

export function RoomCardPreviewSettingsSection() {
  const loaded = resource(() => roomCardPreviewSettingsApi.load());
  const saving = signal(false);
  const feedback = signal<Feedback | null>(null);
  const retryable = signal<boolean | null>(null);

  const loading = computed(
    () =>
      loaded() === undefined &&
      (loaded.state() === "unresolved" || loaded.state() === "pending"),
  );
  const loadError = computed(() => loaded() === undefined && loaded.state() === "errored");
  const enabled = () => loaded() ?? true;

  effect(() => {
    initializeLiveRoomPrefetchPreference();
  });

  const prefetchLoading = () => liveRoomPrefetchPreferenceState() === "loading";
  const prefetchLoadError = () => liveRoomPrefetchPreferenceState() === "error";
  const prefetchSaveError = () => liveRoomPrefetchPreferenceSaveError();

  async function saveRoomCardPreview(next: boolean) {
    if (saving() || loading() || loadError()) return;
    if (loaded() === undefined || enabled() === next) return;

    saving.set(true);
    retryable.set(null);
    feedback.set(null);
    try {
      const returned = await roomCardPreviewSettingsApi.save(next);
      loaded.mutate(returned);
      feedback.set({
        kind: "success",
        text: returned ? "直播卡片悬停预览已开启" : "直播卡片悬停预览已关闭",
      });
    } catch {
      retryable.set(next);
      feedback.set({ kind: "error", text: "直播卡片悬停预览保存失败，请重试。" });
    } finally {
      saving.set(false);
    }
  }

  function retrySave() {
    const next = retryable();
    if (next !== null) void saveRoomCardPreview(next);
  }

  return (
    <SettingsSectionFrame title="直播卡片与预取" testID="settings-room-card-preview-section">
      <If when={loading()}>
        <SettingsRow
          title="正在读取直播卡片预览设置"
          testID="settings-room-card-preview-loading"
          last
        />
      </If>

      <If when={loadError()}>
        <View testID="settings-room-card-preview-load-error" class="gap-3 px-4 py-3">
          <View class="gap-0.5">
            <Text class="text-sm font-medium leading-5 text-foreground">
              直播卡片预览设置读取失败
            </Text>
            <Text class="text-sm leading-[21px] text-muted-foreground">
              请确认本机设置可读后重试。
            </Text>
          </View>
          <Button
            label="重试"
            size="sm"
            accessibilityLabel="重试读取直播卡片预览设置"
            testID="settings-room-card-preview-load-retry"
            onPress={() => void loaded.refetch()}
          />
        </View>
      </If>

      <If when={!loading() && !loadError()}>
        <SettingsRow
          testID="settings-room-card-preview-row"
          title="直播卡片悬停预览"
          hint="悬停时播放静音低画质预览；开启减少动态效果时不播放。"
          last
          control={
            <Switch
              testID="settings-room-card-preview"
              checked={enabled()}
              disabled={saving()}
              accessibilityLabel="直播卡片悬停预览"
              accessibilityDescription={
                enabled()
                  ? "已开启，关闭后悬停直播间卡片不再显示预览"
                  : "已关闭，打开后悬停直播间卡片显示预览"
              }
              {...settingsSwitchStyle}
              onChange={({ checked }) => void saveRoomCardPreview(checked)}
            />
          }
        />
      </If>

      <If when={feedback()}>
        {(current) => (
          <View class="flex-row items-center justify-between gap-3 px-4 pb-3">
            <Text
              testID={
                current().kind === "success"
                  ? "settings-room-card-preview-save-success"
                  : "settings-room-card-preview-save-error"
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
            <If when={retryable() !== null}>
              <Button
                label="重试"
                size="sm"
                disabled={saving()}
                accessibilityLabel="重试保存直播卡片悬停预览"
                testID="settings-room-card-preview-save-retry"
                onPress={retrySave}
              />
            </If>
          </View>
        )}
      </If>

      <Separator class="bg-border-subtle" />

      <If when={prefetchLoading()}>
        <SettingsRow
          title="正在读取直播间预取设置"
          testID="settings-live-room-prefetch-loading"
          last
        />
      </If>

      <If when={prefetchLoadError()}>
        <View testID="settings-live-room-prefetch-load-error" class="gap-3 px-4 py-3">
          <View class="gap-0.5">
            <Text class="text-sm font-medium leading-5 text-foreground">
              {liveRoomPrefetchPreferenceLoadError()}
            </Text>
            <Text class="text-sm leading-[21px] text-muted-foreground">
              请确认本机设置可读后重试。
            </Text>
          </View>
          <Button
            label="重试"
            size="sm"
            accessibilityLabel="重试读取直播间预取设置"
            testID="settings-live-room-prefetch-load-retry"
            onPress={reloadLiveRoomPrefetchPreference}
          />
        </View>
      </If>

      <If when={liveRoomPrefetchPreferenceState() === "ready"}>
        <SettingsRow
          testID="settings-live-room-prefetch-row"
          title="直播间预取"
          hint="鼠标或键盘焦点停留在直播间入口时提前准备播放。"
          last={prefetchSaveError() === null}
          control={
            <Switch
              testID="settings-live-room-prefetch"
              checked={liveRoomPrefetchEnabled()}
              disabled={liveRoomPrefetchPreferenceSaving()}
              accessibilityLabel="直播间预取"
              accessibilityDescription={
                liveRoomPrefetchEnabled()
                  ? "已开启，悬停或聚焦直播间入口时提前准备播放"
                  : "已关闭，悬停或聚焦直播间时不再提前准备播放"
              }
              {...settingsSwitchStyle}
              onChange={({ checked }) => setLiveRoomPrefetchEnabled(checked)}
            />
          }
        />
      </If>

      <If when={prefetchSaveError()}>
        {(current) => (
          <View class="flex-row items-center justify-between gap-3 px-4 pb-3">
            <Text
              testID="settings-live-room-prefetch-save-error"
              role="alert"
              accessibilityLiveRegion="polite"
              accessibilityLabel={current()}
              class="min-w-0 flex-1 text-sm text-destructive"
            >
              {current()}
            </Text>
            <Button
              label="重试"
              size="sm"
              disabled={liveRoomPrefetchPreferenceSaving()}
              accessibilityLabel="重试保存直播间预取设置"
              testID="settings-live-room-prefetch-save-retry"
              onPress={retryLiveRoomPrefetchPreferenceSave}
            />
          </View>
        )}
      </If>
    </SettingsSectionFrame>
  );
}
