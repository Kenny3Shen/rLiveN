import { batch, cleanup, effect, signal, List, resource, Text, View } from "nsh";
import { Popover, Tab, Tabs } from "nsh/base";
import {
  errorMessage,
  isHistoryDatabaseMissingError,
  LIVE_SITE_LABELS,
} from "./liveModel";
import { Button, IconButton } from "../ui";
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

type PickerTab = "favorites" | "history";

type PickerFeedback = {
  text: string;
  failed: boolean;
};

const CHOICE_ROW_CLASS =
  "h-8 min-w-0 flex-1 justify-start rounded-[8px] px-2 text-left hover:bg-media-control-hover active:bg-media-control-hover";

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
  onOpenChange?: (open: boolean) => void;
  onActivity?: () => void;
  picker: LiveDanmakuPickerApi;
}) {
  const favoritesApi = props.picker.favorites;
  const open = signal(false);
  const activeTab = signal<PickerTab>(favoritesApi ? "favorites" : "history");
  const favoriteBusy = signal(false);
  const clearing = signal(false);
  const clearArmed = signal(false);
  const feedback = signal<PickerFeedback | null>(null);

  let disposed = false;
  let lifecycle = 0;
  let reportedOpen = false;
  let favoriteOperation = 0;
  let clearOperation = 0;

  const favorites = resource(
    () =>
      open() && activeTab() === "favorites" && favoritesApi !== undefined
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
    if (next) props.onActivity?.();
  }

  function resetForTarget() {
    lifecycle++;
    favoriteOperation++;
    clearOperation++;
    batch(() => {
      open.set(false);
      activeTab.set(favoritesApi ? "favorites" : "history");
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
    resetForTarget();
  });

  effect(() => {
    if (props.disabled && open()) setOpen(false);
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

  function selectContent(content: string) {
    props.onSelect(content);
    setOpen(false);
  }

  const siteLabel = () => LIVE_SITE_LABELS[props.siteId()];
  const canAddCurrent = () =>
    favoritesApi !== undefined
    && currentDraft().length > 0
    && !favoriteBusy();

  return (
    <Popover
      open={open()}
      placement="top"
      align="start"
      offset={6}
      margin={8}
      closeOnEscape
      closeOnPressOutside
      onOpenChange={({ open: next }) => setOpen(next)}
      popupClass="h-[320px] w-[320px] overflow-hidden rounded-[12px] border border-media-controls-foreground/10 bg-media-popover p-2 text-media-controls-foreground shadow-lg"
      trigger={
        <IconButton
          icon="message-square-plus"
          label="快捷弹幕"
          accessibilityHint="从收藏和发送历史填入弹幕，不直接发送"
          size="iconSm"
          selected={open()}
          disabled={props.disabled}
          testID="live-danmaku-picker-open"
          class="size-7 shrink-0 rounded-[9.6px]"
        />
      }
    >
      <View
        testID="live-danmaku-picker"
        accessibilityLabel={`${siteLabel()}快捷弹幕`}
        class="min-h-0 flex-1 flex-col gap-2"
      >
        <View class="h-7 shrink-0 flex-row items-center justify-between gap-2">
          <Text role="header" class="text-sm font-semibold leading-5 text-media-controls-foreground">
            快捷弹幕
          </Text>
          <IconButton
            icon="x"
            label="关闭快捷弹幕"
            size="iconSm"
            testID="live-danmaku-picker-close"
            class="size-7 rounded-[9.6px]"
            onPress={() => setOpen(false)}
          />
        </View>

        <Tabs
          orientation="horizontal"
          accessibilityLabel="快捷弹幕来源"
          indicatorClass="mx-1 bottom-0 h-0.5 rounded-full bg-media-controls-foreground/70"
          class="h-8 shrink-0 flex-row items-stretch gap-1 border-b border-media-controls-foreground/10"
        >
          <Tab
            selected={activeTab() === "favorites"}
            disabled={favoritesApi === undefined}
            testID="live-danmaku-picker-favorites"
            class="group relative min-w-0 items-center justify-center rounded-[8px] px-2 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => {
              activeTab.set("favorites");
              clearArmed.set(false);
              feedback.set(null);
            }}
          >
            <Text class="text-sm font-medium leading-5 text-media-controls-foreground/65 group-hover:text-media-controls-foreground group-selected:text-media-controls-foreground">
              收藏
            </Text>
          </Tab>
          <Tab
            selected={activeTab() === "history"}
            testID="live-danmaku-picker-history"
            class="group relative min-w-0 items-center justify-center rounded-[8px] px-2 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => {
              activeTab.set("history");
              clearArmed.set(false);
              feedback.set(null);
            }}
          >
            <Text class="text-sm font-medium leading-5 text-media-controls-foreground/65 group-hover:text-media-controls-foreground group-selected:text-media-controls-foreground">
              发送历史
            </Text>
          </Tab>
        </Tabs>

        <If when={activeTab() === "favorites"}>
          <View class="min-h-0 flex-1 flex-col gap-1.5">
            <View class="h-7 shrink-0 flex-row items-center justify-between gap-2 px-0.5">
              <Text class="text-sm text-media-controls-foreground/65">收藏弹幕</Text>
              <Button
                label={favoriteBusy() ? "处理中" : "收藏当前"}
                variant="ghost"
                size="sm"
                disabled={!canAddCurrent()}
                accessibilityHint={
                  currentDraft().length > 0
                    ? "收藏输入框中的弹幕"
                    : "先输入要收藏的弹幕"
                }
                testID="live-danmaku-picker-favorite-add"
                class="h-7 rounded-[8px] px-2 text-media-controls-foreground/75"
                onPress={() => void addFavorite(currentDraft())}
              />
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
                  variant="ghost"
                  size="sm"
                  class="h-7 rounded-[8px] px-2"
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
                estimatedItemSize={40}
                class="min-h-0 flex-1"
              >
                {(item, index) => (
                  <View class="flex-row items-center gap-1">
                    <Button
                      variant="ghost"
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
                      size="iconXs"
                      disabled={favoriteBusy()}
                      testID={`live-danmaku-picker-favorite-remove:${index()}`}
                      class="size-7 shrink-0 rounded-[8px]"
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
              <Text class="text-sm text-media-controls-foreground/65">发送历史</Text>
              <If when={historyItems().length > 0}>
                <Button
                  label={clearing() ? "清空中" : clearArmed() ? "确认清空" : "清空"}
                  variant={clearArmed() ? "danger" : "ghost"}
                  size="sm"
                  loading={clearing()}
                  disabled={clearing()}
                  accessibilityHint={
                    clearArmed()
                      ? `确认清空${siteLabel()}的发送历史`
                      : "再次点击确认清空当前平台的发送历史"
                  }
                  testID="live-danmaku-picker-history-clear"
                  class="h-7 rounded-[8px] px-2"
                  onPress={() => void clearHistory()}
                />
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
                  variant="ghost"
                  size="sm"
                  class="h-7 rounded-[8px] px-2"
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
                estimatedItemSize={40}
                class="min-h-0 flex-1"
              >
                {(item, index) => (
                  <Button
                    variant="ghost"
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
                )}
              </List>
            </If>
          </View>
        </If>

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
    </Popover>
  );
}
