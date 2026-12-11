import {
  cleanup,
  effect,
  resource,
  signal,
  Text,
  View,
  Scroll,
} from "nsh";
import { Dialog, Input } from "nsh/base";
import {
  anchorDisplayName,
  anchorFollowShortStatusLabel,
  anchorFollowSiteLabel,
  isNativeAnchorSite,
  sortAnchorFollowsByStatus,
} from "../follow/anchorFollowModel";
import { AnchorAvatar } from "../follow/AnchorAvatar";
import type { AnchorFollowItem } from "../follow/types";
import { errorMessage } from "../live/liveModel";
import type { LiveApi, LiveSiteId } from "../live/types";
import { LIVE_SITE_IDS } from "../shared/siteId";
import { Badge, Button, ChipTab, ChipTabs, Icon, IconButton } from "../ui";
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
  const mode = signal<"follow" | "room">("follow");
  const siteId = signal<LiveSiteId>("bilibili");
  const roomId = signal("");
  const manualPending = signal(false);
  const manualError = signal<string | null>(null);
  const notice = signal<string | null>(null);
  const revision = signal(0);
  let disposed = false;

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
      if (disposed) return;
      const result = add(candidate);
      if (result === "added") roomId.set("");
    } catch (cause) {
      if (!disposed) {
        manualError.set(errorMessage(cause, "无法获取该直播间。"));
      }
    } finally {
      if (!disposed) manualPending.set(false);
    }
  }

  function close() {
    props.onOpenChange(false);
  }

  return (
    <Dialog
      open={props.open()}
      animation="fade"
      accessibilityLabel="添加直播间"
      accessibilityDescription="从关注列表选择主播，或输入平台房间号"
      class="max-h-[84%] w-[720px] max-w-[92%] overflow-hidden rounded-2xl border border-border bg-popover shadow-2xl"
      backdropClass="bg-overlay"
      onOpenChange={({ open }) => props.onOpenChange(open)}
    >
      <View class="min-h-0 gap-3 p-4">
        <View class="flex-row items-center gap-2">
          <Icon name="radio" size={16} tone="primary" />
          <Text role="header" class="min-w-0 flex-1 text-base font-semibold text-foreground">
            添加直播间
          </Text>
          <IconButton icon="x" label="关闭添加直播间" size="iconSm" onPress={close} />
        </View>

        <View class="flex-row items-center gap-2">
          <View class="h-8 flex-row">
            <ChipTabs label="添加方式">
              <ChipTab
                label="关注"
                selected={mode() === "follow"}
                testID="multi-room-picker-follow"
                onPress={() => {
                  mode.set("follow");
                  manualError.set(null);
                  notice.set(null);
                }}
              />
              <ChipTab
                label="房号"
                selected={mode() === "room"}
                testID="multi-room-picker-room"
                onPress={() => {
                  mode.set("room");
                  manualError.set(null);
                  notice.set(null);
                }}
              />
            </ChipTabs>
          </View>
          <Text class="ml-auto text-xs text-muted-foreground tabular-nums">
            {props.roomCount()}/{props.layout()}
          </Text>
        </View>

        <If when={mode() === "follow"}>
          <View class="min-h-0 gap-2">
            <If when={followList.loading() && !followList()}>
              <View class="flex-row items-center gap-2 rounded-lg bg-muted/35 px-3 py-2">
                <Icon
                  name="loader-circle"
                  size={14}
                  tone="muted"
                  class="animate-spin motion-reduce:animate-none"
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
                    {errorMessage(cause(), "关注列表读取失败。")}
                  </Text>
                  <Button
                    label="重试"
                    size="compact"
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
                <Text class="text-sm text-muted-foreground">暂无可添加的关注主播。</Text>
              </View>
            </If>
            <Scroll class="h-72 rounded-lg border border-border-subtle bg-muted/15">
              <View class="gap-0.5 p-1">
                <Each
                  of={candidates()}
                  key={(item) => multiRoomKey(item.siteId, item.roomId)}
                >
                  {(item) => {
                    const key = () => multiRoomKey(item().siteId, item().roomId);
                    const added = () => props.activeKeys().has(key());
                    const name = () =>
                      anchorDisplayName(item().userName, item().roomId);
                    return (
                      <View
                        testID={`multi-room-picker-follow:${key()}`}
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
          </View>
        </If>

        <If when={mode() === "room"}>
          <View class="gap-3">
            <View class="h-8 flex-row">
              <ChipTabs label="平台">
                <Each of={LIVE_SITE_IDS} key={(site) => site}>
                  {(site) => (
                    <ChipTab
                      label={SITE_SHORT_LABELS[site()]}
                      selected={siteId() === site()}
                      onPress={() => {
                        siteId.set(site());
                        manualError.set(null);
                      }}
                    />
                  )}
                </Each>
              </ChipTabs>
            </View>
            <View class="gap-1.5">
              <Text class="text-sm font-medium text-foreground">房间号</Text>
              <View class="flex-row items-center gap-2">
                <Input
                  testID="multi-room-picker-room-id"
                  class={`${inputClass} min-w-0 flex-1`}
                  value={roomId()}
                  placeholder={
                    siteId() === "youtube" ? "输入视频 ID、@频道或直播链接" : "输入房间号"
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
                  label={manualPending() ? "添加中…" : "加入"}
                  variant="primary"
                  size="sm"
                  loading={manualPending()}
                  disabled={full()}
                  accessibilityLabel="按房间号加入多画面"
                  testID="multi-room-picker-room-add"
                  onPress={() => void submitManual()}
                />
              </View>
              <If when={full()}>
                <Text class="text-xs text-muted-foreground">
                  当前布局已满。先移除一路或切换更大布局。
                </Text>
              </If>
              <If when={manualError()}>
                {(message) => (
                  <Text role="alert" class="text-sm text-destructive">
                    {message()}
                  </Text>
                )}
              </If>
            </View>
          </View>
        </If>

        <If when={notice()}>
          {(message) => (
            <Text
              accessibilityLiveRegion="polite"
              class="rounded-lg bg-muted/45 px-3 py-2 text-sm text-muted-foreground"
            >
              {message()}
            </Text>
          )}
        </If>

        <View class="flex-row items-center justify-between gap-3 border-t border-border-subtle pt-3">
          <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
            每个画面独立取流，可分别调节音量或静音。
          </Text>
          <Button label="完成" size="sm" accessibilityLabel="完成添加直播间" onPress={close} />
        </View>
      </View>
    </Dialog>
  );
}
