import {
  cleanup,
  effect,
  resource,
  reduceMotion,
  signal,
  Text,
  View,
  Scroll,
} from "nsh";
import { Dialog, Input, Select } from "nsh/base";
import {
  anchorDisplayName,
  anchorFollowShortStatusLabel,
  anchorFollowSiteLabel,
  isNativeAnchorSite,
  sortAnchorFollowsByStatus,
} from "../follow/anchorFollowModel";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import type { AnchorFollowItem } from "../follow/types";
import { errorMessage, isHistoryDatabaseMissingError } from "../live/liveModel";
import type { LiveApi, LiveSiteId } from "../live/types";
import { LIVE_SITE_IDS } from "../shared/siteId";
import {
  Badge,
  Button,
  Icon,
  IconButton,
  LoadingIndicator,
  Separator,
} from "../ui";
import { SiteLogo } from "../ui/SiteLogo";
import type { AnchorFollowsApi } from "./multiRoomApi";
import {
  liveRoomToCandidate,
  multiRoomKey,
  type MultiRoomAddResult,
  type MultiRoomCandidate,
  type MultiRoomLayout,
} from "./multiRoomModel";

const SITE_SHORT_LABELS: Record<LiveSiteId, string> = {
  bilibili: "B站",
  douyu: "斗鱼",
  huya: "虎牙",
  douyin: "抖音",
  twitch: "Twitch",
  youtube: "YouTube",
  acfun: "AcFun",
};

const SITE_ITEMS = LIVE_SITE_IDS.map((siteId) => ({
  value: siteId,
  title: SITE_SHORT_LABELS[siteId],
}));

const inputClass =
  "h-9 rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-ring";

type NativeFollow = AnchorFollowItem & { siteId: LiveSiteId };

function resultMessage(result: MultiRoomAddResult, capacity: number): string {
  switch (result) {
    case "added":
      return "已加入多画面。";
    case "exists":
      return "该直播间已在多画面中。";
    case "full":
      return `多画面已满，当前最多 ${capacity} 路。`;
  }
}

export function MultiRoomPicker(props: {
  api: LiveApi;
  follows: AnchorFollowsApi;
  open: () => boolean;
  onOpenChange: (open: boolean) => void;
  layout: () => MultiRoomLayout;
  roomCount: () => number;
  activeKeys: () => ReadonlySet<string>;
  onAdd: (candidate: MultiRoomCandidate) => MultiRoomAddResult;
}) {
  const siteId = signal<LiveSiteId>("bilibili");
  const roomId = signal("");
  const manualPending = signal(false);
  const manualError = signal<string | null>(null);
  const notice = signal<string | null>(null);
  const revision = signal(0);
  let disposed = false;
  let request = 0;

  const followList = resource(
    () => (props.open() ? revision() + 1 : false),
    () => props.follows.list(),
  );

  const full = () => props.roomCount() >= props.layout();
  const candidates = () =>
    sortAnchorFollowsByStatus(
      (followList() ?? []).filter(
        (item): item is NativeFollow => isNativeAnchorSite(item.siteId),
      ),
    ) as NativeFollow[];

  cleanup(() => {
    disposed = true;
  });

  effect(() => {
    if (props.open()) return;
    request += 1;
    manualError.set(null);
    notice.set(null);
    manualPending.set(false);
  });

  function add(candidate: MultiRoomCandidate) {
    const result = props.onAdd(candidate);
    notice.set(resultMessage(result, props.layout()));
    return result;
  }

  async function submitManual() {
    if (manualPending() || full()) return;
    const id = roomId().trim();
    if (!id) {
      manualError.set("请输入房间号。");
      return;
    }
    const site = siteId();
    const generation = ++request;
    manualPending.set(true);
    manualError.set(null);
    notice.set(null);
    try {
      let candidate: MultiRoomCandidate;
      if (props.api.lookupRoom) {
        const room = await props.api.lookupRoom({ siteId: site, roomId: id });
        candidate = liveRoomToCandidate(site, room);
      } else {
        candidate = {
          siteId: site,
          roomId: id,
          title: `房间 ${id}`,
          userName: `房间 ${id}`,
        };
      }
      if (disposed || generation !== request || !props.open()) return;
      const result = add(candidate);
      if (result === "added") roomId.set("");
    } catch (cause) {
      if (!disposed && generation === request && props.open()) {
        manualError.set(errorMessage(cause, "无法获取该直播间。"));
      }
    } finally {
      if (!disposed && generation === request) manualPending.set(false);
    }
  }

  function close() {
    props.onOpenChange(false);
  }

  return (
    <Dialog
      testID="multi-room-picker"
      open={props.open()}
      animation={reduceMotion() ? "none" : "fade"}
      accessibilityLabel="添加直播间"
      accessibilityDescription="从关注列表选择主播，或输入平台房间号"
      class="absolute left-1/2 top-1/2 h-[460px] max-h-[84%] w-[720px] min-w-0 max-w-[92%] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-2xl"
      backdropClass="bg-overlay"
      onOpenChange={({ open }) => props.onOpenChange(open)}
    >
      <View class="min-h-0 min-w-0 flex-1 flex-col gap-4 p-4">
        <View class="shrink-0 flex-row items-center gap-2">
          <Icon name="radio" size={16} tone="primary" />
          <Text role="header" class="min-w-0 flex-1 text-base font-semibold text-foreground">
            添加直播间
          </Text>
          <Badge
            label={`${props.roomCount()}/${props.layout()}`}
            tone="secondary"
            pill
            class="tabular-nums"
            testID="multi-room-picker-count"
          />
          <IconButton
            icon="x"
            label="关闭添加直播间"
            size="iconSm"
            testID="multi-room-picker-close"
            onPress={close}
          />
        </View>

        <View testID="multi-room-picker-manual" class="shrink-0 gap-2">
          <Text role="header" class="text-sm font-semibold text-foreground">
            按房号添加
          </Text>
          <View class="flex-row items-end gap-2">
            <View class="w-36 shrink-0 gap-1.5">
              <Text class="text-sm font-medium text-foreground">平台</Text>
              <Select
                items={SITE_ITEMS}
                value={siteId()}
                disabled={manualPending() || full()}
                accessibilityLabel="添加直播间的平台"
                testID="multi-room-picker-platform"
                popupClass="min-w-40 rounded-(--radius) border border-border bg-popover p-1 shadow-lg"
                itemClass="rounded-md px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted"
                onChange={({ value }) => {
                  const next = LIVE_SITE_IDS.find((site) => site === value);
                  if (!next) return;
                  siteId.set(next);
                  manualError.set(null);
                }}
                trigger={
                  <View class="h-9 w-full flex-row items-center gap-2 rounded-lg border border-input bg-background px-2.5 outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40">
                    <SiteLogo siteId={siteId()} className="size-4" />
                    <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                      {SITE_SHORT_LABELS[siteId()]}
                    </Text>
                    <Icon name="chevron-down" size={14} tone="muted" />
                  </View>
                }
              />
            </View>
            <View class="min-w-0 flex-1 gap-1.5">
              <Text class="text-sm font-medium text-foreground">房间号</Text>
              <View class="flex-row items-center gap-2">
                <Input
                  testID="multi-room-picker-room-id"
                  class={`${inputClass} min-w-0 flex-1`}
                  value={roomId()}
                  placeholder={
                    siteId() === "youtube" ? "视频 ID、@频道或直播链接" : "输入房间号"
                  }
                  autoComplete="off"
                  submitBehavior="submit"
                  disabled={manualPending() || full()}
                  accessibilityLabel="直播间房号"
                  onChange={({ value }) => {
                    roomId.set(value);
                    if (manualError()) manualError.set(null);
                  }}
                  onSubmit={() => void submitManual()}
                />
                <Button
                  label={manualPending() ? "添加中…" : full() ? "已满" : "添加"}
                  variant="primary"
                  size="sm"
                  class="h-9"
                  loading={manualPending()}
                  disabled={full()}
                  accessibilityLabel="按房间号加入多画面"
                  testID="multi-room-picker-room-add"
                  onPress={() => void submitManual()}
                />
              </View>
            </View>
          </View>
          <If when={manualError()}>
            {(message) => (
              <Text role="alert" class="text-sm text-destructive">
                {message()}
              </Text>
            )}
          </If>
        </View>

        <Separator class="shrink-0" />

        <View testID="multi-room-picker-follows" class="min-h-0 flex-1 gap-2">
          <View class="flex-row items-center gap-2">
            <Text role="header" class="text-sm font-semibold text-foreground">
              关注
            </Text>
            <Badge
              label={String(candidates().length)}
              tone="muted"
              pill
              class="tabular-nums"
            />
          </View>
          <If when={followList.loading() && !followList()}>
            <View class="flex-row items-center gap-2 rounded-lg bg-muted/35 px-3 py-2">
              <LoadingIndicator
                label="正在加载关注列表"
                size={14}
                testID="multi-room-picker-loading"
              />
              <Text class="text-sm text-muted-foreground">正在加载关注列表…</Text>
            </View>
          </If>
          <If when={followList.error()}>
            {(cause) => (
              <View
                role="alert"
                class="flex-row items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2"
              >
                <Icon name="circle-alert" size={14} tone="destructive" />
                <Text class="min-w-0 flex-1 text-sm text-destructive">
                  {isHistoryDatabaseMissingError(cause())
                    ? "请先在历史页创建本机数据库。"
                    : errorMessage(cause(), "关注列表读取失败。")}
                </Text>
                <Button
                  label="重试"
                  size="compact"
                  testID="multi-room-picker-retry"
                  onPress={() => revision.update((value) => value + 1)}
                />
              </View>
            )}
          </If>
          <If
            when={
              !followList.loading() &&
              !followList.error() &&
              candidates().length === 0
            }
          >
            <View class="items-center gap-1 rounded-lg bg-muted/25 px-3 py-8">
              <Icon name="follow" size={18} tone="muted" />
              <Text class="text-sm text-muted-foreground">暂无可添加的关注主播</Text>
            </View>
          </If>
          <If when={!followList.error() && candidates().length > 0}>
            <Scroll class="min-h-0 flex-1 rounded-lg border border-border-subtle bg-muted/15">
              <View class="gap-0.5 p-1">
                <Each
                  of={candidates()}
                  key={(item) => multiRoomKey(item.siteId, item.roomId)}
                >
                  {(item) => {
                    const key = () => multiRoomKey(item().siteId, item().roomId);
                    const testKey = () => `${item().siteId}:${item().roomId}`;
                    const added = () => props.activeKeys().has(key());
                    const name = () =>
                      anchorDisplayName(item().userName, item().roomId);
                    return (
                      <View
                        testID={`multi-room-picker-follow:${testKey()}`}
                        class="flex-row items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-muted/60"
                      >
                        <AnchorAvatar
                          face={() => item().face ?? null}
                          name={name}
                          class="size-8"
                        />
                        <View class="min-w-0 flex-1 gap-0.5">
                          <Text class="truncate text-sm font-medium text-foreground">
                            {name()}
                          </Text>
                          <View class="flex-row items-center gap-1">
                            <Text class="text-xs text-muted-foreground">
                              {anchorFollowSiteLabel(item().siteId)}
                            </Text>
                            <Badge
                              label={anchorFollowShortStatusLabel(item().liveStatus)}
                              tone={
                                item().liveStatus === true
                                  ? "success"
                                  : item().liveStatus === false
                                    ? "muted"
                                    : "outline"
                              }
                              pill
                            />
                          </View>
                        </View>
                        <Button
                          variant={added() ? "ghost" : "secondary"}
                          size="sm"
                          label={added() ? "已添加" : full() ? "已满" : "加入"}
                          disabled={added() || full()}
                          accessibilityLabel={
                            added()
                              ? `${name()}已添加`
                              : full()
                                ? "多画面已满"
                                : `将${name()}加入多画面`
                          }
                          testID={`multi-room-picker-add:${testKey()}`}
                          onPress={() =>
                            add({
                              siteId: item().siteId,
                              roomId: item().roomId,
                              title: item().userName,
                              userName: item().userName,
                              cover: item().face,
                            })
                          }
                        />
                      </View>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
          </If>
        </View>

        <If when={notice()}>
          {(message) => (
            <Text
              accessibilityLiveRegion="polite"
              testID="multi-room-picker-notice"
              class="shrink-0 rounded-lg bg-muted/45 px-3 py-2 text-sm text-muted-foreground"
            >
              {message()}
            </Text>
          )}
        </If>

        <View class="shrink-0 flex-row justify-end border-t border-border-subtle pt-3">
          <Button
            label="完成"
            size="sm"
            accessibilityLabel="完成添加直播间"
            testID="multi-room-picker-done"
            onPress={close}
          />
        </View>
      </View>
    </Dialog>
  );
}
