import { batch, cleanup, computed, effect, Image, signal, List, resource, Text, untracked, View } from "nsh";
import { Tab, Tabs } from "nsh/base";
import smileImage from "../../assets/danmaku-emoji/smile.svg";
import laughImage from "../../assets/danmaku-emoji/laugh.svg";
import heartImage from "../../assets/danmaku-emoji/heart.svg";
import likeImage from "../../assets/danmaku-emoji/like.svg";
import wowImage from "../../assets/danmaku-emoji/wow.svg";
import partyImage from "../../assets/danmaku-emoji/party.svg";
import clapImage from "../../assets/danmaku-emoji/clap.svg";
import dogeImage from "../../assets/danmaku-emoji/doge.svg";
import {
  errorMessage,
  isHistoryDatabaseMissingError,
  LIVE_SITE_LABELS,
} from "./liveModel";
import { Button, Icon, IconButton } from "../ui";
import { colorMotion, createTabTransition } from "../ui/motion";
import { MediaPopover } from "../ui/MediaPopup";
import type { DanmakuFavoritesApi, LiveSiteId } from "./types";

export type LiveDanmakuHistoryEntry = {
  content: string;
  sentAt: number;
};

export type LiveDanmakuPickerApi = {
  favorites?: DanmakuFavoritesApi;
  listHistory: (siteId: LiveSiteId) => Promise<LiveDanmakuHistoryEntry[]>;
  clearHistory: (siteId: LiveSiteId) => Promise<void>;
};

type PickerTab = "emoji" | "favorites" | "history";

type PickerFeedback = {
  text: string;
  failed: boolean;
};

const CHOICE_ROW_CLASS =
  "h-8 min-w-0 flex-1 justify-start px-2 text-left";
const PICKER_TABS: readonly { id: PickerTab; label: string }[] = [
  { id: "emoji", label: "表情" },
  { id: "favorites", label: "收藏" },
  { id: "history", label: "历史" },
];
const EMOJIS = [
  { label: "微笑", value: "😀", source: smileImage },
  { label: "笑哭", value: "😆", source: laughImage },
  { label: "爱心", value: "❤️", source: heartImage },
  { label: "点赞", value: "👍", source: likeImage },
  { label: "惊讶", value: "😮", source: wowImage },
  { label: "庆祝", value: "🎉", source: partyImage },
  { label: "鼓掌", value: "👏", source: clapImage },
  { label: "Doge", value: "🐶", source: dogeImage },
];

/**
 * 底栏输入框的快捷填充。
 *
 * 只从当前平台的本机收藏和旧库发送历史中取内容并填入草稿，不触发发送。
 * 收藏与历史都随当前平台重新读取；清空历史需要二次点击确认，且只清理
 * 当前平台。
 */
export function LiveDanmakuPicker(props: {
  siteId: () => LiveSiteId;
  roomKey: () => string;
  disabled: boolean;
  draft: () => string;
  onSelect: (content: string) => void;
  onSelectEmoji: (emoji: string) => void;
  onOpenChange?: (open: boolean) => void;
  picker: LiveDanmakuPickerApi;
}) {
  const favoritesApi = props.picker.favorites;
  const open = signal(false);
  const activeTab = signal<PickerTab>("emoji");
  const tabTransition = createTabTransition(activeTab, () => PICKER_TABS.findIndex((tab) => tab.id === activeTab()));
  const favoriteBusy = signal(false);
  const clearing = signal(false);
  const clearArmed = signal(false);
  const feedback = signal<PickerFeedback | null>(null);

  let disposed = false;
  let lifecycle = 0;
  let reportedOpen = false;
  let favoriteOperation = 0;
  let clearOperation = 0;
  let pendingSelection: (() => void) | undefined;

  const favorites = resource(
    () =>
      open() && activeTab() !== "emoji" && favoritesApi !== undefined
        ? props.siteId()
        : null,
    async (siteId) => ({ siteId, items: (await favoritesApi?.list(siteId)) ?? [] }),
  );
  const history = resource(
    () => (open() && activeTab() === "history" ? props.siteId() : null),
    async (siteId) => ({ siteId, items: await props.picker.listHistory(siteId) }),
  );
  const favoriteItems = () => {
    const result = favorites();
    return result?.siteId === props.siteId() ? result.items : [];
  };
  const historyItems = () => {
    const result = history();
    return result?.siteId === props.siteId() ? result.items : [];
  };
  const currentDraft = () => props.draft().trim();
  const favoriteContents = computed(() => new Set(favoriteItems().map((item) => item.content)));

  function reportOpen(next: boolean) {
    if (reportedOpen === next) return;
    reportedOpen = next;
    props.onOpenChange?.(next);
  }

  function setOpen(next: boolean) {
    if (disposed || open() === next) return;
    batch(() => {
      open.set(next);
      if (!next) {
        clearArmed.set(false);
        feedback.set(null);
      }
    });
    reportOpen(next);
  }

  function resetForTarget() {
    lifecycle++;
    favoriteOperation++;
    clearOperation++;
    pendingSelection = undefined;
    batch(() => {
      open.set(false);
      activeTab.set("emoji");
      clearArmed.set(false);
      feedback.set(null);
      favoriteBusy.set(false);
      clearing.set(false);
    });
    reportOpen(false);
  }

  let currentTarget = "";
  effect(() => {
    const next = `${props.siteId()}\u0000${props.roomKey()}`;
    if (next === currentTarget) return;
    currentTarget = next;
    untracked(resetForTarget);
  });

  effect(() => {
    if (props.disabled && open()) untracked(() => setOpen(false));
  });

  effect(() => {
    if (!clearArmed()) return;
    const timer = setTimeout(() => clearArmed.set(false), 3_000);
    return () => clearTimeout(timer);
  });

  cleanup(() => {
    if (disposed) return;
    disposed = true;
    lifecycle++;
    reportOpen(false);
  });

  function isStale(siteId: LiveSiteId, revision: number): boolean {
    return (
      disposed
      || lifecycle !== revision
      || props.siteId() !== siteId
    );
  }

  async function addFavorite(content: string) {
    const api = favoritesApi;
    const normalized = content.trim();
    if (!api || !normalized || favoriteBusy()) return;
    const revision = lifecycle;
    const siteId = props.siteId();
    const operation = ++favoriteOperation;
    favoriteBusy.set(true);
    feedback.set(null);
    try {
      await api.add(siteId, normalized);
      if (isStale(siteId, revision)) return;
      favorites.mutate({
        siteId,
        items: [
          { content: normalized, addedAt: Date.now() },
          ...favoriteItems().filter((item) => item.content !== normalized),
        ],
      });
      favorites.refetch();
      feedback.set({ text: "已收藏弹幕。", failed: false });
    } catch (error) {
      if (isStale(siteId, revision)) return;
      feedback.set({
        text: `收藏失败：${errorMessage(error, "请重试。")}`,
        failed: true,
      });
    } finally {
      if (!disposed && operation === favoriteOperation) {
        favoriteBusy.set(false);
      }
    }
  }

  async function removeFavorite(content: string) {
    const api = favoritesApi;
    if (!api || favoriteBusy()) return;
    const revision = lifecycle;
    const siteId = props.siteId();
    const operation = ++favoriteOperation;
    favoriteBusy.set(true);
    feedback.set(null);
    try {
      await api.remove(siteId, content);
      if (isStale(siteId, revision)) return;
      favorites.mutate({ siteId, items: favoriteItems().filter((item) => item.content !== content) });
      favorites.refetch();
      feedback.set({ text: "已移除收藏。", failed: false });
    } catch (error) {
      if (isStale(siteId, revision)) return;
      feedback.set({
        text: `收藏未移除：${errorMessage(error, "请重试。")}`,
        failed: true,
      });
    } finally {
      if (!disposed && operation === favoriteOperation) {
        favoriteBusy.set(false);
      }
    }
  }

  async function clearHistory() {
    if (clearing() || historyItems().length === 0) return;
    if (!clearArmed()) {
      clearArmed.set(true);
      return;
    }

    clearArmed.set(false);
    const revision = lifecycle;
    const siteId = props.siteId();
    const operation = ++clearOperation;
    clearing.set(true);
    feedback.set(null);
    try {
      await props.picker.clearHistory(siteId);
      if (isStale(siteId, revision)) return;
      history.mutate({ siteId, items: [] });
      history.refetch();
      feedback.set({ text: "已清空当前平台的发送历史。", failed: false });
    } catch (error) {
      if (isStale(siteId, revision)) return;
      history.refetch();
      feedback.set({
        text: `清空发送历史失败：${errorMessage(error, "请重试。")}`,
        failed: true,
      });
    } finally {
      if (!disposed && operation === clearOperation) {
        clearing.set(false);
      }
    }
  }

  function selectContent(content: string, emoji = false) {
    pendingSelection = () => (emoji ? props.onSelectEmoji : props.onSelect)(content);
    setOpen(false);
  }

  const siteLabel = () => LIVE_SITE_LABELS[props.siteId()];
  const canAddCurrent = () =>
    favoritesApi !== undefined
    && currentDraft().length > 0
    && !favoriteBusy();

  return (
    <MediaPopover
      radiusClass="rounded-(--radius)"
      popupClass="overflow-hidden p-2"
      open={open()}
      placement="top"
      align="start"
      offset={6}
      margin={8}
      closeOnEscape
      closeOnPressOutside
      onOpenChange={({ open: next }) => setOpen(next)}
      onClose={() => {
        const selection = pendingSelection;
        pendingSelection = undefined;
        if (!disposed && !open() && !props.disabled) selection?.();
      }}
      popupStyle={{ width: 320, height: 320 }}
      trigger={
        <IconButton
          icon="smile-plus"
          label="快捷弹幕"
          tooltip="表情、收藏和发送历史"
          accessibilityHint="从表情、收藏和发送历史填入弹幕，不直接发送"
          size="mediaCompact"
          selected={open()}
          disabled={props.disabled}
          testID="live-danmaku-picker-open"
          class="selected:bg-media-control-hover"
        />
      }
    >
      <View
        testID="live-danmaku-picker"
        accessibilityLabel={`${siteLabel()}快捷弹幕`}
        class="min-h-0 flex-1 flex-col gap-2"
      >
        <Text role="header" class="px-0.5 text-sm font-semibold leading-5 text-media-controls-foreground">
          快捷弹幕
        </Text>

        <Tabs
          orientation="horizontal"
          accessibilityLabel="快捷弹幕来源"
          indicatorClass="bottom-0 h-0.5 bg-media-controls-foreground"
          class="h-7 shrink-0 flex-row items-stretch border-b border-media-controls-foreground/15"
        >
          <Each of={PICKER_TABS} key={(tab) => tab.id}>
            {(tab) => (
              <Tab
                selected={activeTab() === tab().id}
                disabled={tab().id === "favorites" && favoritesApi === undefined}
                testID={`live-danmaku-picker-${tab().id}`}
                class="group min-w-0 flex-1 items-center justify-center px-2 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                onPress={() => {
                  activeTab.set(tab().id);
                  clearArmed.set(false);
                  feedback.set(null);
                }}
              >
                <Text class={`text-center text-sm font-medium leading-5 text-media-controls-foreground/70 group-hover:text-media-controls-foreground group-selected:text-media-controls-foreground ${colorMotion}`}>
                  {tab().label}
                </Text>
              </Tab>
            )}
          </Each>
        </Tabs>

        <View style={tabTransition()} class="min-h-0 flex-1 flex-col">
        <If when={activeTab() === "emoji"}>
          <View class="grid grid-cols-4 gap-1">
            <Each of={EMOJIS} key={(emoji) => emoji.value}>
              {(emoji) => (
                <Button
                  variant="media"
                  size="icon"
                  class="size-12"
                  accessibilityLabel={`插入表情 ${emoji().label}`}
                  onPress={() => selectContent(emoji().value, true)}
                >
                  <Image src={emoji().source} accessible={false} accessibilityElementsHidden class="size-7 object-contain" />
                </Button>
              )}
            </Each>
          </View>
        </If>

        <If when={activeTab() === "favorites"}>
          <View class="min-h-0 flex-1 flex-col gap-1.5">
            <View class="h-7 shrink-0 flex-row items-center justify-between gap-2 px-0.5">
              <Text class="text-xs text-media-controls-foreground/70">收藏弹幕</Text>
              <Button
                variant="media"
                size="compact"
                disabled={!canAddCurrent()}
                accessibilityHint={
                  currentDraft().length > 0
                    ? "收藏输入框中的弹幕"
                    : "先输入要收藏的弹幕"
                }
                testID="live-danmaku-picker-favorite-add"
                class="gap-1 px-2"
                onPress={() => void addFavorite(currentDraft())}
              >
                <Icon name="star" size={14} tone="media" />
                <Text class="text-xs text-media-controls-foreground">收藏当前</Text>
              </Button>
            </View>

            <If when={favorites.loading() && favoriteItems().length === 0}>
              <Text class="px-1 py-2 text-sm text-media-controls-foreground/65">
                正在读取收藏…
              </Text>
            </If>
            <If when={favorites.state() === "errored" && favoriteItems().length === 0}>
              <View class="flex-row items-center justify-between gap-2 px-1 py-2">
                <Text class="min-w-0 flex-1 text-sm text-destructive">
                  {isHistoryDatabaseMissingError(favorites.error())
                    ? "请先在历史页创建本机数据库。"
                    : "无法读取收藏"}
                </Text>
                <Button
                  label="重试"
                  variant="media"
                  size="compact"
                  onPress={favorites.refetch}
                />
              </View>
            </If>
            <If
              when={
                !favorites.loading()
                && favorites.state() !== "errored"
                && favoriteItems().length === 0
              }
            >
              <Text class="px-1 py-2 text-sm text-media-controls-foreground/65">
                暂无收藏弹幕
              </Text>
            </If>
            <If when={favoriteItems().length > 0}>
              <List
                testID="live-danmaku-picker-favorites-list"
                accessibilityLabel="收藏弹幕"
                each={favoriteItems()}
                keyExtractor={(item) => item.content}
                estimatedItemSize={34}
                class="min-h-0 flex-1"
              >
                {(item, index) => (
                  <View class="h-[34px] flex-row items-center gap-1">
                    <Button
                      variant="media"
                      size="sm"
                      class={CHOICE_ROW_CLASS}
                      accessibilityLabel={`填入收藏弹幕：${item().content}`}
                      testID={`live-danmaku-picker-choice:${index()}`}
                      onPress={() => selectContent(item().content)}
                    >
                      <Text class="min-w-0 truncate text-left text-sm leading-5 text-media-controls-foreground">
                        {item().content}
                      </Text>
                    </Button>
                    <IconButton
                      icon="trash"
                      label={`移除收藏 ${item().content}`}
                      size="mediaCompact"
                      disabled={favoriteBusy()}
                      testID={`live-danmaku-picker-favorite-remove:${index()}`}
                      onPress={() => void removeFavorite(item().content)}
                    />
                  </View>
                )}
              </List>
            </If>
          </View>
        </If>

        <If when={activeTab() === "history"}>
          <View class="min-h-0 flex-1 flex-col gap-1.5">
            <View class="h-7 shrink-0 flex-row items-center justify-between gap-2 px-0.5">
              <Text class="text-xs text-media-controls-foreground/70">发送历史</Text>
              <If when={historyItems().length > 0}>
                <Button
                  variant={clearArmed() ? "danger" : "media"}
                  size="compact"
                  loading={clearing()}
                  disabled={clearing()}
                  accessibilityHint={
                    clearArmed()
                      ? `确认清空${siteLabel()}的发送历史`
                      : "再次点击确认清空当前平台的发送历史"
                  }
                  testID="live-danmaku-picker-history-clear"
                  class="gap-1 px-2"
                  onPress={() => void clearHistory()}
                >
                  <Icon name="trash" size={14} tone={clearArmed() ? "destructive" : "media"} />
                  <Text class={`text-xs ${clearArmed() ? "text-destructive" : "text-media-controls-foreground"}`}>
                    {clearing() ? "清空中" : clearArmed() ? "确认清空" : "清空"}
                  </Text>
                </Button>
              </If>
            </View>

            <If when={history.loading() && historyItems().length === 0}>
              <Text class="px-1 py-2 text-sm text-media-controls-foreground/65">
                正在读取发送历史…
              </Text>
            </If>
            <If when={history.state() === "errored" && historyItems().length === 0}>
              <View class="flex-row items-center justify-between gap-2 px-1 py-2">
                <Text class="min-w-0 flex-1 text-sm text-destructive">
                  {isHistoryDatabaseMissingError(history.error())
                    ? "请先在历史页创建本机数据库。"
                    : "无法读取发送历史"}
                </Text>
                <Button
                  label="重试"
                  variant="media"
                  size="compact"
                  onPress={history.refetch}
                />
              </View>
            </If>
            <If
              when={
                !history.loading()
                && history.state() !== "errored"
                && historyItems().length === 0
              }
            >
              <Text class="px-1 py-2 text-sm text-media-controls-foreground/65">
                暂无发送记录
              </Text>
            </If>
            <If when={historyItems().length > 0}>
              <List
                testID="live-danmaku-picker-history-list"
                accessibilityLabel="发送历史"
                each={historyItems()}
                keyExtractor={(item) => `${item.sentAt}:${item.content}`}
                estimatedItemSize={34}
                class="min-h-0 flex-1"
              >
                {(item, index) => (
                  <View class="h-[34px] flex-row items-center gap-1">
                    <Button
                      variant="media"
                      size="sm"
                      class={CHOICE_ROW_CLASS}
                      accessibilityLabel={`填入发送历史：${item().content}`}
                      testID={`live-danmaku-picker-choice:${index()}`}
                      onPress={() => selectContent(item().content)}
                    >
                      <Text class="min-w-0 truncate text-left text-sm leading-5 text-media-controls-foreground">
                        {item().content}
                      </Text>
                    </Button>
                    <If when={favoritesApi}>
                      <IconButton
                        icon="star"
                        label={favoriteContents().has(item().content) ? "已收藏" : `收藏 ${item().content}`}
                        size="mediaCompact"
                        disabled={favoriteBusy() || favoriteContents().has(item().content)}
                        onPress={() => void addFavorite(item().content)}
                      />
                    </If>
                  </View>
                )}
              </List>
            </If>
          </View>
        </If>
        </View>

        <If when={feedback()}>
          {(result) => (
            <Text
              testID="live-danmaku-picker-feedback"
              role={result().failed ? "alert" : undefined}
              accessibilityLiveRegion="polite"
              class={`shrink-0 text-sm ${
                result().failed
                  ? "text-destructive"
                  : "text-media-controls-foreground/70"
              }`}
            >
              {result().text}
            </Text>
          )}
        </If>
      </View>
    </MediaPopover>
  );
}
