import { cleanup, computed, effect, Text, untracked, View } from "nsh";
import { createNavStack, NavPage, NavStack } from "nsh/base";
import type { AnchorFollowApi } from "../follow/types";
import type { RecordingController } from "../recording/recordingController";
import type { LiveApi, LiveRoomItem, LiveRoomTarget, LiveSiteId } from "./types";
import type { LiveResultKind } from "./liveModel";
import { LiveBrowse } from "./LiveBrowse";
import { createLiveBrowseSession, type LiveBrowseSession } from "./liveBrowseSession";
import { dismissLiveRoomPreview } from "./liveRoomPreview";
import type { LiveRoomPrefetch } from "./liveRoomPrefetch";
import { LiveRoomView } from "./LiveRoomView";
import type { RoomImage } from "./roomTransition";

export { createLiveBrowseSession } from "./liveBrowseSession";

export type LivePageProps = {
  api: LiveApi;
  session?: LiveBrowseSession;
  follows?: AnchorFollowApi;
  recording?: RecordingController;
  prefetch?: LiveRoomPrefetch;
  target: LiveRoomTarget | null;
  onOpen: (target: LiveRoomTarget, image?: RoomImage) => void;
  onBack: () => void;
  onBrowse?: () => void;
  onWindowFillChange?: (filled: boolean) => void;
};

export function LivePage(props: LivePageProps) {
  const session = props.session ?? createLiveBrowseSession(props.api);

  effect(() => session.ensureLoaded(props.target !== null));
  cleanup(dismissLiveRoomPreview);

  function directOpen() {
    const target = session.openDirect();
    if (target !== null) props.onOpen(target);
  }

  function loadMore(site: LiveSiteId, kind: LiveResultKind, revision: number, retry: boolean) {
    if (props.target === null) session.loadMore(site, kind, revision, retry);
  }

  function openRoom(room: LiveRoomItem, image?: RoomImage) {
    dismissLiveRoomPreview();
    props.onOpen({ siteId: session.siteId(), roomId: room.roomId, summary: room }, image);
  }

  function browsePage() {
    return (
      <NavPage headerVisible={false} contentBackground={false} testID="live-browse-page" class="flex-1 android:bg-background">
        <If when={session.defaultSaveFailed()}>
          <Text accessibilityLiveRegion="polite" class="px-5 py-2 text-sm text-muted-foreground">
            默认平台未保存，本次切换仍然有效。
          </Text>
        </If>
        <LiveBrowse
          active={() => props.target === null}
          siteId={session.siteId}
          view={session.view}
          search={session.search}
          onOpenSearch={session.openSearch}
          state={session.currentResults}
          kind={session.resultKind}
          directory={session.directory}
          selectedCategory={session.selectedCategory}
          scrollTop={session.scrollTop}
          failedCovers={session.failedCovers}
          lookupRoom={props.api.lookupRoom}
          follows={props.follows}
          preview={props.api.roomPreview}
          prefetch={props.prefetch}
          sites={session.enabledSites}
          sitesLoading={session.settingsLoading}
          sitesError={session.settingsErrorText}
          onRetrySites={session.reloadSites}
          onSiteChange={session.selectSite}
          onDraftChange={session.updateDraft}
          onScopeChange={session.changeScope}
          onStatusFilterChange={session.changeStatusFilter}
          onSearch={() => session.submitSearch()}
          onReuseSearch={session.submitSearch}
          onClearSearch={session.clearSearch}
          onDirectOpen={directOpen}
          onRefresh={session.refresh}
          onLoadMore={loadMore}
          onOpenCategoryCatalog={session.openCategoryCatalog}
          onCloseOverlay={session.closeBrowseOverlay}
          onCategorySelect={session.selectCategory}
          onCategoryRetry={session.retryCategories}
          onOpenRoom={openRoom}
          onCoverError={session.markCoverFailed}
          onScroll={session.saveScroll}
        />
      </NavPage>
    );
  }

  function roomPage(inStack: boolean) {
    const initial = props.target;
    if (!initial) return null;
    const target = computed((last: LiveRoomTarget | undefined): LiveRoomTarget => props.target ?? last ?? initial);
    return (
      <LiveRoomView
        inStack={inStack}
        recording={props.recording}
        api={props.api}
        follows={props.follows}
        prefetch={props.prefetch}
        target={target}
        disabledSiteIds={session.disabledSiteIds}
        onOpenRoom={props.onOpen}
        onBack={props.onBack}
        onBrowse={props.onBrowse}
        onWindowFillChange={props.onWindowFillChange}
      />
    );
  }

  function browseStack() {
    const stack = createNavStack<"browse" | "room">(["browse"]);
    const inRoom = computed(() => props.target !== null);
    effect(() => {
      const showRoom = inRoom();
      untracked(() => {
        if (showRoom === (stack.routes().length > 1)) return;
        stack.setRoutes(showRoom ? ["browse", "room"] : ["browse"]);
      });
    });
    return (
      <NavStack state={stack} testID="live-stack" class="min-h-0 flex-1">
        {(route) => route === "browse" ? browsePage() : roomPage(true)}
      </NavStack>
    );
  }

  const hasBrowsed = computed((previous: boolean | undefined): boolean => !!previous || props.target === null);
  return (
    <View testID="live-page" class="min-h-0 flex-1">
      <If when={hasBrowsed()} else={roomPage(false)}>
        {browseStack()}
      </If>
    </View>
  );
}
