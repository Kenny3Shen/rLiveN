import { effect, keymap, platform, signal, View } from "nsh";
import { BackHandler } from "nsh/mobile";
import { isMobile } from "../shell/device";
import { AboutSettingsSection } from "./AboutSettingsSection";
import { AccountSettingsSection } from "./AccountSettingsSection";
import { AppearanceSettingsSection } from "./AppearanceSettingsSection";
import { DanmakuAppearanceSettingsSection } from "./DanmakuAppearanceSettingsSection";
import { DanmakuFilterSettingsSection } from "./DanmakuFilterSettingsSection";
import { DataManagementSettingsSection } from "./DataManagementSettingsSection";
import { HomeEntrySettingsSection } from "./HomeEntrySettingsSection";
import { LiveCaptionSettingsSection } from "./LiveCaptionSettingsSection";
import { VideoDubbingSettingsSection } from "./VideoDubbingSettingsSection";
import {
  LiveStartNotificationSettingsSection,
  type LiveStartNotificationControls,
} from "./LiveStartNotificationSettingsSection";
import { NetworkSettingsSection } from "./NetworkSettingsSection";
import { PlatformSettingsSection } from "./PlatformSettingsSection";
import { QualitySettingsSection } from "./QualitySettingsSection";
import { VideoRecommendApi } from "./VideoRecommendApi";
import { BlockedVideoAuthorsRow } from "./BlockedVideoAuthorsRow";
import { SettingsRow, SettingsSectionFrame } from "./SettingsSectionFrame";
import { RecordingSettingsSection } from "./RecordingSettingsSection";
import { RoomCardPreviewSettingsSection } from "./RoomCardPreviewSettingsSection";
import { SettingsDetail } from "./SettingsDetail";
import {
  SettingsOverview,
  type SettingsSectionId,
} from "./SettingsOverview";
import type { HomeEntryControls } from "./homeEntryPreference";
import type { ProxySettingsApi } from "./proxySettings";
import type { WebAccountSession } from "./webAccountSession";

export type { LiveStartNotificationControls };

export function SettingsPage(props: {
  webAccounts: WebAccountSession;
  loadProxySettings: ProxySettingsApi["load"];
  saveProxySettings: ProxySettingsApi["save"];
  onIptvCustomM3uUrlChange?: (url: string | null) => void;
  homeEntry?: HomeEntryControls;
  liveStartNotifications?: LiveStartNotificationControls;
  onBilibiliChange?: (appChanged: boolean) => void;
  onOpenHistory?: () => void;
  onPlayDirect?: (url: string) => void;
  isActive?: () => boolean;
  recordingEnabled?: boolean;
}) {
  const activeSection = signal<SettingsSectionId | null>(null);
  const query = signal("");
  const dialogOpen = signal(false);
  const returning = signal(false);

  function canOpen(section: SettingsSectionId) {
    switch (section) {
      case "home":
        return props.homeEntry !== undefined;
      case "history":
        return props.onOpenHistory !== undefined;
      case "recording":
        return props.recordingEnabled === true;
      case "appearance":
      case "playback":
      case "platform":
      case "network":
      case "about":
      case "data":
      case "account":
        return true;
      default:
        return false;
    }
  }

  function openSection(section: SettingsSectionId) {
    if (!canOpen(section)) return;
    if (section === "history") {
      props.onOpenHistory?.();
      return;
    }
    returning.set(false);
    if (section === "account") props.webAccounts.check();
    activeSection.set(section);
    if (section !== "platform") return;
    const notifications = props.liveStartNotifications;
    if (notifications?.state() === "error") notifications.reload();
    notifications?.refreshPermission();
  }

  function backToSettingsRoot() {
    returning.set(true);
    activeSection.set(null);
    dialogOpen.set(false);
  }

  effect(() => {
    if (activeSection() === null || dialogOpen() || props.isActive?.() === false) return;
    return keymap.bind("escape", backToSettingsRoot, { scope: "app" });
  });

  effect(() => {
    if (activeSection() === null || props.isActive?.() === false) return;
    return BackHandler.on("press", () => {
      if (dialogOpen()) return false;
      backToSettingsRoot();
      return true;
    });
  });

  return (
    <View testID="settings-page" class="min-h-0 flex-1 flex-col">
      <If when={activeSection() === null}>
        <SettingsOverview
          expiredCookieDescription={props.webAccounts.expiredCookieDescription()}
          query={query()}
          onQueryChange={(value) => query.set(value)}
          canOpen={canOpen}
          onOpen={openSection}
          returning={returning()}
        />
      </If>

      <If when={activeSection()}>
        {(section) => (
          <SettingsDetail section={section} onBack={backToSettingsRoot}>
            <If when={section() === "home" ? props.homeEntry : undefined}>
              {(homeEntry) => <HomeEntrySettingsSection homeEntry={homeEntry()} />}
            </If>

            <If when={section() === "appearance"}>
              <AppearanceSettingsSection onDialogOpenChange={dialogOpen.set} />
            </If>

            <If when={section() === "playback"}>
              <QualitySettingsSection />
              <SettingsSectionFrame title="视频">
                <SettingsRow title="推荐接口" hint="切换视频首页的推荐来源。短视频始终使用 App API。" control={<VideoRecommendApi settings />} />
                <BlockedVideoAuthorsRow onDialogOpenChange={dialogOpen.set} />
              </SettingsSectionFrame>
              <If when={!isMobile}>
                <RoomCardPreviewSettingsSection />
              </If>
              <DanmakuAppearanceSettingsSection />
              <LiveCaptionSettingsSection onDialogOpenChange={dialogOpen.set} />
              <If when={platform.os === "windows"}>
                <VideoDubbingSettingsSection />
              </If>
              <DanmakuFilterSettingsSection onDialogOpenChange={dialogOpen.set} />
            </If>

            <If when={section() === "platform"}>
              <PlatformSettingsSection />
              {props.liveStartNotifications ? (
                <LiveStartNotificationSettingsSection
                  controls={props.liveStartNotifications}
                />
              ) : null}
            </If>

            <If when={section() === "network"}>
              <NetworkSettingsSection
                loadProxySettings={props.loadProxySettings}
                saveProxySettings={props.saveProxySettings}
                onPlayDirect={props.onPlayDirect}
                onIptvCustomM3uUrlChange={props.onIptvCustomM3uUrlChange}
              />
            </If>

            <If when={section() === "account"}>
              <AccountSettingsSection
                webAccounts={props.webAccounts}
                onDialogOpenChange={dialogOpen.set}
                onBilibiliChange={props.onBilibiliChange}
              />
            </If>

            <If when={section() === "recording" && props.recordingEnabled}>
              <RecordingSettingsSection />
            </If>

            <If when={section() === "data"}>
              <DataManagementSettingsSection
                onDialogOpenChange={dialogOpen.set}
                onCookiesChanged={props.webAccounts.credentialsChanged}
                onBilibiliChange={props.onBilibiliChange}
                homeEntry={props.homeEntry}
                liveStartNotifications={props.liveStartNotifications}
              />
            </If>

            <If when={section() === "about"}>
              <AboutSettingsSection onDialogOpenChange={dialogOpen.set} />
            </If>
          </SettingsDetail>
        )}
      </If>
    </View>
  );
}
