import { cleanup, linkedSignal, mount, platform, resource, signal, Storage, Text, View } from "nsh";
import { Application, Window } from "nsh/desktop";
import { AppStorage, DouyuCheckin, Settings } from "rlive-native";
import "./assets/geist-latin-wght-normal.woff2";
import "./assets/GEIST-LICENSE.txt?url";
import theme from "./theme.json";
import { createDownloadsSession, Downloads, DownloadsPage } from "./src/downloads";
import { FollowPage } from "./src/follow/FollowPage";
import { createAnchorFollowsApi } from "./src/follow/anchorFollowsApi";
import { IptvFollowPage } from "./src/follow/IptvFollowPage";
import { LiveStartToasts, createLiveStartToasts } from "./src/follow/LiveStartToasts";
import { createLiveStartNotifications } from "./src/follow/liveStartNotifications";
import { HistoryPage } from "./src/history/HistoryPage";
import { IptvPage } from "./src/iptv/IptvPage";
import { createIptvBrowseSession } from "./src/iptv/iptvBrowseSession";
import {
  checkChannels,
  favoriteLibrary,
  favorites,
  loadPlaylist,
  mediaPreview,
} from "./src/iptvNative";
import { LivePage } from "./src/live/LivePage";
import { createLiveBrowseSession } from "./src/live/liveBrowseSession";
import { createLiveRoomPrefetch } from "./src/live/liveRoomPrefetch";
import { liveApi } from "./src/liveNative";
import { MultiRoomPage } from "./src/multiRoom";
import { initializePlayerAudioPreference } from "./src/player/playerAudioPreference";
import { RecordingWindowFeedback } from "./src/recording/RecordingWindowFeedback";
import { createRecordingController, recordingMessage, type RecordingController } from "./src/recording/recordingController";
import { initializeLiveRoomPrefetchPreference, initializeThemePreference, liveRoomPrefetchEnabled, proxySettingsApi, SettingsPage } from "./src/settings";
import { createBilibiliTvExpiryNotice } from "./src/settings/bilibiliTvExpiryNotice";
import { SettingsWithDirectPlayback } from "./src/settings/SettingsWithDirectPlayback";
import { readStartupPreferences } from "./src/settings/startupPreferences";
import { createWebAccountSession } from "./src/settings/webAccountSession";
import { initializeWindowAppearance, windowBackdrop } from "./src/settings/windowBackdrop";
import { AppShell } from "./src/shell/AppShell";
import { isMobile } from "./src/shell/device";
import { isSiteId } from "./src/shared/siteId";
import { Button, FeedbackToasts } from "./src/ui";
import { initializeTabTransitionPreference } from "./src/ui/tabTransitionPreference";
import { UpdateDialog } from "./src/updates/UpdateDialog";
import { UpdateNotifier } from "./src/updates/UpdateNotifier";
import { initializeUpdateCheck, updateCandidate, updateNotice } from "./src/updates/updateSession";
import { createVideoCatalog } from "./src/video/VideoCatalog";
import { VideoFavoritesPage } from "./src/video/VideoFavoritesPage";
import { VideoFollowsPage } from "./src/video/VideoFollowsPage";
import { VideoPage } from "./src/video/VideoPage";
import { videoWorkKind } from "./src/video/routes";

function App(props: { recording: RecordingController }) {
  const startup = platform.os === "android" || platform.os === "windows" ? readStartupPreferences() : undefined;
  const liveBrowse = createLiveBrowseSession(liveApi, startup);
  initializeThemePreference(startup);
  initializeWindowAppearance();
  void initializeTabTransitionPreference();
  const prefetch = createLiveRoomPrefetch(liveApi.roomPreparation, liveRoomPrefetchEnabled);
  const toasts = createLiveStartToasts();
  const liveStartNotifications = createLiveStartNotifications(toasts, startup);
  const follows = createAnchorFollowsApi(liveStartNotifications);
  const videoCatalog = createVideoCatalog();
  const downloads = createDownloadsSession();
  const iptvBrowse = createIptvBrowseSession(loadPlaylist);
  const iptvCustomSource = resource(async () => (await Settings.getIptvCustomM3uUrl())?.trim() || null);
  const iptvCustomSourceOverride = signal<string | null | undefined>(undefined);
  const iptvCustomSourceUrl = () => {
    const override = iptvCustomSourceOverride();
    return override !== undefined ? override : iptvCustomSource() ?? null;
  };
  const iptvCustomSourceLoading = () => {
    if (iptvCustomSourceOverride() !== undefined) return false;
    const state = iptvCustomSource.state();
    return state !== "ready" && state !== "refreshing";
  };
  function updateIptvCustomSource(url: string | null) {
    iptvCustomSource.mutate(url);
    iptvCustomSourceOverride.set(url);
  }
  const videoFollowGroup = signal<string | null>(null);
  const updateDialogOpen = linkedSignal(() => !isMobile && updateNotice() !== null);
  const webAccounts = createWebAccountSession();
  const bilibiliTvExpiryNotice = createBilibiliTvExpiryNotice({
    show: toasts.showBilibiliTvExpired,
    dismiss: toasts.dismissBilibiliTvExpired,
  });
  const backgroundFrame = requestAnimationFrame(() => {
    void Storage.removeItem("rlive-playback-line-preferences").catch(() => {});
    initializePlayerAudioPreference();
    initializeLiveRoomPrefetchPreference(startup);
    webAccounts.check();
    void DouyuCheckin.start().catch(() => {});
    initializeUpdateCheck();
  });
  cleanup(() => cancelAnimationFrame(backgroundFrame));

  return (
    <Downloads.Provider value={downloads}>
      <AppShell
      startup={startup}
      updateAvailable={!isMobile && updateCandidate() !== null}
      expiredCookieDescription={webAccounts.expiredCookieDescription()}
      activeRecordingCount={props.recording.activeCount}
      activeDownloadCount={() => downloads.activeCount()}
      onOpenUpdate={() => updateDialogOpen.set(true)}
      guardNavigation={props.recording.guardLeave}
      onOpenIptv={iptvBrowse.start}
      onOpeningRoom={prefetch.retain}
      overlay={(onWatch) => (
        <>
          <FeedbackToasts>
            <If when={isMobile}><UpdateNotifier /></If>
            <LiveStartToasts toasts={toasts} onWatch={onWatch} />
          </FeedbackToasts>
          <If when={!isMobile}>
            <UpdateDialog
              open={updateDialogOpen()}
              onClose={() => updateDialogOpen.set(false)}
              recordingActive={() => props.recording.active().length > 0 || props.recording.hasWork()}
            />
          </If>
        </>
      )}
      history={({ openRoom, openLive, openVideo, openVideoBrowse, state, rememberState, back }) => (
        <HistoryPage
          onBack={back}
          prefetch={prefetch}
          onOpenLive={openLive}
          onOpenVideoLibrary={openVideoBrowse}
          onOpenVideo={(item, image) => {
            if (!videoWorkKind(item.kind)) return;
            const partId = item.kind === "acfun" ? item.partId : item.epId || (item.cid ? String(item.cid) : "");
            openVideo({ kind: item.kind, id: item.oid, partId: partId || undefined }, image);
          }}
          canOpenRoom={isSiteId}
          initialState={state}
          onRememberState={rememberState}
          onOpenRoom={(siteId, roomId, image, summary) => {
            if (isSiteId(siteId)) openRoom({ siteId, roomId, summary }, image);
          }}
        />
      )}
      live={(target, onOpen, onBack, onBrowse, onWindowFillChange) => (
        <LivePage
          session={liveBrowse}
          api={liveApi}
          prefetch={prefetch}
          recording={props.recording}
          follows={follows}
          target={target()}
          onOpen={onOpen}
          onBack={onBack}
          onBrowse={onBrowse}
          onWindowFillChange={onWindowFillChange}
        />
      )}
      video={({ entry, hasBack, back, onWindowFillChange, onMobilePlayerChange }) => (
        <VideoPage
          catalog={videoCatalog}
          entry={entry()}
          onExit={hasBack() ? back : undefined}
          onWindowFillChange={onWindowFillChange}
          onMobilePlayerChange={onMobilePlayerChange}
        />
      )}
      multiRoom={({ onWindowFillChange }) => <MultiRoomPage api={liveApi} follows={follows} onWindowFillChange={onWindowFillChange} />}
      follow={(actions) => (
        <FollowPage
          onMobilePlayerChange={actions.onMobilePlayerChange}
          view={actions.activeView()}
          prefetch={prefetch}
          recording={props.recording}
          onViewChange={actions.selectView}
          follows={follows}
          onOpenRoom={actions.openRoom}
          initialState={actions.initialState}
          onBrowseLive={actions.openLive}
          onOpenHistory={actions.openHistory}
          video={() => (
            <VideoFollowsPage
              initialState={videoFollowGroup()}
              onGroupChange={videoFollowGroup.set}
              onOpenAuthor={(id, title) => actions.openVideo({ kind: "author", id, title })}
              onBrowseVideos={actions.openVideoBrowse}
            />
          )}
          downloads={(onPlayingChange) => <DownloadsPage onPlayingChange={onPlayingChange} />}
          favorites={() => <VideoFavoritesPage initialView={actions.favoriteView()} onOpen={actions.openVideo} />}
          iptv={(onPlayingChange) => (
            <IptvFollowPage
              recording={props.recording}
              library={favoriteLibrary}
              mediaPreview={mediaPreview}
              onBrowse={actions.openIptv}
              onPlayingChange={onPlayingChange}
              onWindowFillChange={actions.onWindowFillChange}
            />
          )}
        />
      )}
      iptv={(actions) => (
        <IptvPage
          session={iptvBrowse}
          recording={props.recording}
          favorites={favorites}
          mediaPreview={mediaPreview}
          loadPlaylist={loadPlaylist}
          checkChannels={checkChannels}
          customSourceUrl={iptvCustomSourceUrl()}
          customSourceLoading={iptvCustomSourceLoading()}
          onWindowFillChange={actions.onWindowFillChange}
          onMobilePlayerChange={actions.onMobilePlayerChange}
        />
      )}
      settings={({ openHistory, onWindowFillChange, onMobilePlayerChange, homeEntry }) => (
        <SettingsWithDirectPlayback
          onMobilePlayerChange={onMobilePlayerChange}
          mediaPreview={mediaPreview}
          onWindowFillChange={onWindowFillChange}
          settings={(onPlayDirect, isActive) => (
            <SettingsPage
              recordingEnabled
              webAccounts={webAccounts}
              homeEntry={homeEntry}
              loadProxySettings={proxySettingsApi.load}
              saveProxySettings={proxySettingsApi.save}
              onIptvCustomM3uUrlChange={updateIptvCustomSource}
              liveStartNotifications={liveStartNotifications}
              onBilibiliChange={(appChanged) => {
                if (appChanged) bilibiliTvExpiryNotice.authorizationChanged();
                videoCatalog.invalidateBilibili();
                liveBrowse.invalidateBilibili();
              }}
              onOpenHistory={openHistory}
              onPlayDirect={onPlayDirect}
              isActive={isActive}
            />
          )}
        />
      )}
      />
    </Downloads.Provider>
  );
}

function RecordingAppWindow() {
  let initialError: string | null = null;
  try {
    AppStorage.initialize();
  } catch (error) {
    initialError = error instanceof Error ? error.message : typeof error === "string" ? error : "应用存储目录初始化失败。";
  }
  if (initialError !== null) return <StorageFailure initialError={initialError} />;
  Settings.applyThemeFonts(theme.cssVars.theme["font-sans"], theme.cssVars.theme["font-mono"]);
  const recording = createRecordingController();
  const askExit = signal(false);
  const closing = signal(false);

  async function finishExit() {
    if (closing()) return;
    closing.set(true);
    try {
      await recording.shutdown();
      Application.quit();
    } catch (error) {
      closing.set(false);
      recording.notify(`录制收尾失败：${recordingMessage(error)}`, true);
    }
  }

  function requestExit() {
    if (closing() || recording.leaveChoice()) return;
    recording.cancelLeave();
    if (recording.hasWork()) askExit.set(true);
    else void finishExit();
  }

  cleanup(Application.on("quitRequest", requestExit));
  if (isMobile) {
    return (
      <View class="flex-1 bg-background">
        <App recording={recording} />
        <RecordingWindowFeedback
          controller={recording}
          exitOpen={askExit()}
          closing={closing()}
          onCancelExit={() => askExit.set(false)}
          onConfirmExit={() => void finishExit()}
        />
      </View>
    );
  }

  return (
    <Window
      id="main"
      title="rLiveN"
      backdrop={windowBackdrop()}
      titleBar={{ style: "hidden", height: 36 }}
      defaultSize={{ width: 1280, height: 720 }}
      minSize={{ width: 960, height: 600 }}
      closeOnPress={false}
      onClosePress={requestExit}
    >
      <View class="flex-1">
        <App recording={recording} />
        <RecordingWindowFeedback
          controller={recording}
          exitOpen={askExit()}
          closing={closing()}
          onCancelExit={() => askExit.set(false)}
          onConfirmExit={() => void finishExit()}
        />
      </View>
    </Window>
  );
}

function StorageFailure(props: { initialError: string }) {
  const storageReady = signal(false);
  const storageError = signal<string | null>(props.initialError);

  function initializeStorage() {
    try {
      AppStorage.initialize();
      storageError.set(null);
      storageReady.set(true);
    } catch (error) {
      storageError.set(error instanceof Error ? error.message : typeof error === "string" ? error : "应用存储目录初始化失败。");
      storageReady.set(false);
    }
  }

  return (
    <If
      when={storageReady()}
      else={
        <View testID="app-storage-error" role="alert" class="min-h-0 flex-1 items-center justify-center gap-4 bg-background px-6">
          <Text role="header" accessibilityLevel={1} class="text-lg font-semibold text-foreground">无法准备应用存储</Text>
          <Text accessibilityLiveRegion="polite" class="max-w-md text-center text-base leading-6 text-muted-foreground">
            {storageError() ?? "应用存储目录初始化失败。"}
          </Text>
          <Button label="重试" variant="primary" accessibilityLabel="重试初始化应用存储" testID="app-storage-retry" onPress={initializeStorage} />
        </View>
      }
    >
      {() => <RecordingAppWindow />}
    </If>
  );
}

mount(RecordingAppWindow);
