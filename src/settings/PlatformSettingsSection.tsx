import { computed, resource, signal, Text, View } from "nsh";
import { Switch } from "nsh/base";
import {
  enabledSiteIds,
  LIVE_SITE_IDS,
  SITE_LABELS,
} from "../shared/siteId";
import type { SiteId } from "../shared/types/live";
import { Button } from "../ui";
import { SiteLogo } from "../ui/SiteLogo";
import {
  SettingsRow,
  SettingsSectionFrame,
  settingsSwitchStyle,
} from "./SettingsSectionFrame";
import { platformSettingsApi } from "./native";

type Feedback = {
  kind: "success" | "error";
  text: string;
};

type PendingWrite = {
  siteId: SiteId;
  enabled: boolean;
};

export function PlatformSettingsSection() {
  const disabledSiteIds = resource(platformSettingsApi.load);
  const saving = signal(false);
  const feedback = signal<Feedback | null>(null);
  const pendingWrite = signal<PendingWrite | null>(null);

  const loading = () => disabledSiteIds.state() === "unresolved" || disabledSiteIds.loading();
  const loadError = () => disabledSiteIds.state() === "errored";
  const enabled = computed(() => enabledSiteIds(disabledSiteIds()));

  async function setSiteEnabled(siteId: SiteId, nextEnabled: boolean) {
    if (saving() || loading() || loadError()) return;
    if (!nextEnabled && enabled().length <= 1) return;

    saving.set(true);
    feedback.set(null);
    pendingWrite.set(null);
    try {
      disabledSiteIds.mutate(await platformSettingsApi.setSiteEnabled(siteId, nextEnabled));
      feedback.set({
        kind: "success",
        text: `${nextEnabled ? "已启用" : "已停用"}${SITE_LABELS[siteId]}`,
      });
    } catch {
      pendingWrite.set({ siteId, enabled: nextEnabled });
      feedback.set({ kind: "error", text: "平台设置保存失败，请重试。" });
    } finally {
      saving.set(false);
    }
  }

  function retryWrite() {
    const pending = pendingWrite();
    if (!pending) return;
    pendingWrite.set(null);
    void setSiteEnabled(pending.siteId, pending.enabled);
  }

  return (
    <SettingsSectionFrame title="直播平台" testID="platform-settings">
      <If when={loading()}>
        <SettingsRow testID="platform-loading" title="正在读取直播平台设置" last />
      </If>

      <If when={loadError()}>
        <View testID="platform-load-error" class="gap-3 px-4 py-3">
          <View class="gap-0.5">
            <Text class="text-sm font-medium leading-5 text-foreground">直播平台读取失败</Text>
            <Text class="text-sm leading-[21px] text-muted-foreground">
              请确认本机设置可读后重试。
            </Text>
          </View>
          <Button
            label="重试"
            size="sm"
            accessibilityLabel="重试读取直播平台设置"
            testID="platform-load-retry"
            onPress={() => void disabledSiteIds.refetch()}
          />
        </View>
      </If>

      <If when={!loading() && !loadError()}>
        <View class="flex-col">
          <Each of={LIVE_SITE_IDS} key={(siteId) => siteId}>
            {(siteId) => {
              const isEnabled = () => enabled().includes(siteId());
              const isLastEnabled = () => isEnabled() && enabled().length === 1;
              const isLastRow = () => siteId() === LIVE_SITE_IDS[LIVE_SITE_IDS.length - 1];
              return (
                <SettingsRow
                  testID={`platform-row:${siteId()}`}
                  last={isLastRow()}
                  title={
                    <View class="flex-row items-center gap-2">
                      <SiteLogo siteId={siteId()} />
                      <Text class="text-sm font-medium leading-5 text-foreground">
                        {SITE_LABELS[siteId()]}
                      </Text>
                    </View>
                  }
                  control={
                    <Switch
                      testID={`platform-enabled:${siteId()}`}
                      checked={isEnabled()}
                      disabled={isLastEnabled() || saving()}
                      accessibilityLabel={SITE_LABELS[siteId()]}
                      accessibilityDescription={
                        isLastEnabled()
                          ? "需至少保留一个平台"
                          : isEnabled()
                            ? "已启用，关闭后从发现和关注中隐藏"
                            : "已停用，打开后重新显示"
                      }
                      {...settingsSwitchStyle}
                      onChange={({ checked }) => void setSiteEnabled(siteId(), checked)}
                    />
                  }
                />
              );
            }}
          </Each>
        </View>
      </If>

      <If when={feedback()}>
        {(current) => (
          <View class="flex-row items-center justify-between gap-3 px-4 py-3">
            <Text
              testID={
                current().kind === "success" ? "platform-save-success" : "platform-save-error"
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
            <If when={pendingWrite()}>
              <Button
                label="重试"
                size="sm"
                disabled={saving()}
                accessibilityLabel="重试保存直播平台设置"
                testID="platform-save-retry"
                onPress={retryWrite}
              />
            </If>
          </View>
        )}
      </If>
    </SettingsSectionFrame>
  );
}
