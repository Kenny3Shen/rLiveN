import { computed, effect, resource, signal, Text, View } from "nsh";
import { Button, Separator, Switch, useFeedback } from "../ui";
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

export function RoomCardPreviewSettingsSection() {
  const loaded = resource(() => roomCardPreviewSettingsApi.load());
  const saving = signal(false);
  const notify = useFeedback("settings-room-card-preview-save");
  const notifyPrefetch = useFeedback("settings-live-room-prefetch-save");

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
  effect(() => {
    const text = liveRoomPrefetchPreferenceSaveError();
    notifyPrefetch(text ? {
      kind: "error", text,
      retryLabel: "重试保存直播间预取设置",
      retry: retryLiveRoomPrefetchPreferenceSave,
    } : null);
  });

  async function saveRoomCardPreview(next: boolean) {
    if (saving() || loading() || loadError()) return;
    if (loaded() === undefined || enabled() === next) return;

    saving.set(true);
    notify(null);
    try {
      const returned = await roomCardPreviewSettingsApi.save(next);
      loaded.mutate(returned);
      notify({
        kind: "success",
        text: returned ? "直播卡片悬停预览已开启" : "直播卡片悬停预览已关闭",
      });
    } catch {
      notify({
        kind: "error",
        text: "直播卡片悬停预览保存失败，请重试。",
        retryLabel: "重试保存直播卡片悬停预览",
        retry: () => void saveRoomCardPreview(next),
      });
    } finally {
      saving.set(false);
    }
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
          last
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
    </SettingsSectionFrame>
  );
}
