import { reduceMotion, Text, View, type ViewStyle } from "nsh";
import { Dialog, Switch } from "nsh/base";
import type { LiveApi } from "../live/types";
import {
  Badge,
  Button,
  Icon,
  IconButton,
  PageTab,
  PageTabs,
  TooltipHint,
} from "../ui";
import type { AnchorFollowsApi } from "./multiRoomApi";
import {
  MULTI_ROOM_FOUR_LAYOUT_OPTIONS,
  MULTI_ROOM_LAYOUT_OPTIONS,
  multiRoomEntryTitle,
  multiRoomGridStyle,
  multiRoomSlotLabel,
  multiRoomSlotStyle,
  multiRoomSwapTargets,
  visibleMultiRoomSlots,
  type MultiRoomFourLayout,
  type MultiRoomLayout,
} from "./multiRoomModel";
import { MultiRoomPicker } from "./MultiRoomPicker";
import { createMultiRoomState } from "./multiRoomState";
import { MultiRoomTile } from "./MultiRoomTile";

export type MultiRoomPageProps = {
  api: LiveApi;
  follows: AnchorFollowsApi;
  onWindowFillChange?: (full: boolean) => void;
};

const switchStyle = {
  class:
    "shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
  hitSlop: { left: 12, right: 12, top: 8, bottom: 8 },
  trackClass:
    "h-[18.4px] w-8 rounded-full bg-input checked:bg-primary disabled:opacity-50 transition-colors duration-200 motion-reduce:transition-none",
  thumbClass:
    "size-4 translate-x-[1.2px] rounded-full bg-primary-foreground checked:translate-x-[15px] transition-transform duration-200 motion-reduce:transition-none",
} as const;

function EmptySlot(props: {
  index: number;
  style: ViewStyle;
  layout: () => MultiRoomLayout;
  fourLayout: () => MultiRoomFourLayout;
  onAdd: () => void;
}) {
  const label = () =>
    multiRoomSlotLabel(props.index, props.layout(), props.fourLayout());
  return (
    <View
      testID={`multi-room-empty-slot:${props.index}`}
      class="items-center justify-center bg-muted/20 hover:bg-muted/30 focus-within:bg-muted/30"
      style={props.style}
    >
      <IconButton
        icon="plus"
        label={`添加到${label()}`}
        tooltip="添加直播间"
        size="iconSm"
        onPress={props.onAdd}
      />
    </View>
  );
}

export function MultiRoomPage(props: MultiRoomPageProps) {
  const state = createMultiRoomState(props.onWindowFillChange);
  const entries = () =>
    visibleMultiRoomSlots(state.slots(), state.layout(), state.filled());
  const activeKeys = () =>
    new Set(
      state
        .slots()
        .flatMap((room) => (room ? [room.key] : [])),
    );

  function openPicker() {
    state.pickerOpen.set(true);
  }

  return (
    <View
      testID="multi-room-page"
      role="region"
      accessibilityLabel="多画面"
      class="min-h-0 flex-1 flex-col bg-background"
    >
      <If when={!state.filled()}>
        <View
          testID="multi-room-toolbar"
          role="toolbar"
          accessibilityLabel="多画面工具栏"
          class="min-h-11 shrink-0 flex-row flex-wrap items-center gap-x-3 gap-y-2 border-b border-border-subtle bg-sidebar/70 px-3 py-1.5"
        >
          <View class="min-w-0 flex-row items-center gap-2">
            <Icon name="layout-grid" size={16} tone="primary" />
            <Text role="header" class="text-sm font-medium text-foreground">
              多画面
            </Text>
            <Badge
              label={`${state.roomCount()}/${state.layout()}`}
              tone="secondary"
              pill
              class="tabular-nums"
              testID="multi-room-room-count"
            />
          </View>

          <View
            testID="multi-room-layout-controls"
            class="h-8 min-w-0 flex-row items-center gap-2"
          >
            <View class="h-4 w-px shrink-0 bg-border" />
            <PageTabs label="多画面布局" compact>
              {MULTI_ROOM_LAYOUT_OPTIONS.map((option) => (
                <PageTab
                  label={`${option}画面`}
                  selected={state.layout() === option}
                  disabled={state.roomCount() > option}
                  compact
                  accessibilityLabel={
                    option === 2 ? "2 画面左右等分布局" : `${option} 画面布局`
                  }
                  testID={`multi-room-layout:${option}`}
                  onPress={() => state.setLayout(option)}
                />
              ))}
            </PageTabs>
            <If when={state.layout() === 4}>
              <View class="h-8 min-w-0 flex-row items-center gap-2">
                <View class="h-4 w-px shrink-0 bg-border" />
                <PageTabs label="四画面排列" compact>
                  {MULTI_ROOM_FOUR_LAYOUT_OPTIONS.map((option) => (
                    <PageTab
                      label={option === "main-left" ? "主画面靠左" : "四画面均分"}
                      selected={state.fourLayout() === option}
                      compact
                      testID={`multi-room-four-layout:${option}`}
                      onPress={() => state.setFourLayout(option)}
                    />
                  ))}
                </PageTabs>
              </View>
            </If>
          </View>

          <View
            testID="multi-room-actions"
            class="ml-auto flex-row flex-wrap items-center justify-end gap-2"
          >
            <View class="flex-row items-center gap-2">
              <Switch
                {...switchStyle}
                testID="multi-room-energy-saving"
                checked={state.energySaving()}
                accessibilityLabel="节能模式"
                accessibilityDescription="开启后副画面优先使用平台提供的最低清晰度"
                onChange={({ checked }) => state.setEnergySaving(checked)}
              />
              <Text class="text-sm text-muted-foreground">节能</Text>
            </View>
            <View class="h-4 w-px shrink-0 bg-border" />
            <Button
              label="同步起播"
              variant="secondary"
              size="compact"
              disabled={state.roomCount() < 2}
              accessibilityLabel="同步起播"
              accessibilityHint="只重新取流，不对齐播放时钟；起播仍以每路媒体时钟推进为准。"
              tooltip={
                <TooltipHint label="只重新取流，不对齐播放时钟；起播仍以每路媒体时钟推进为准。" />
              }
              testID="multi-room-sync-start"
              onPress={state.syncStart}
            />
            <Badge
              label={`${state.startedCount()}/${state.roomCount()} 起播`}
              tone={
                state.roomCount() > 0 &&
                state.startedCount() === state.roomCount()
                  ? "success"
                  : "muted"
              }
              pill
              class="tabular-nums"
              testID="multi-room-started-count"
            />
            <View class="h-4 w-px shrink-0 bg-border" />
            <IconButton
              icon="plus"
              label="添加直播间"
              tooltip="添加直播间"
              size="iconSm"
              disabled={state.roomCount() >= state.layout()}
              testID="multi-room-add"
              onPress={openPicker}
            />
            <IconButton
              icon="trash"
              label="清空多画面"
              tooltip="清空多画面"
              size="iconSm"
              disabled={state.roomCount() === 0}
              testID="multi-room-clear"
              onPress={() => state.clearOpen.set(true)}
            />
          </View>
        </View>
      </If>

      <View
        testID="multi-room-grid"
        role="region"
        accessibilityLabel="多画面直播"
        class="min-h-0 flex-1 overflow-hidden bg-border/60"
        style={multiRoomGridStyle(
          state.layout(),
          state.fourLayout(),
          state.filled(),
        )}
      >
        <Each
          of={entries()}
          key={(slot) =>
            slot.kind === "room" ? `room:${slot.room.key}` : `empty:${slot.slotIndex}`
          }
        >
          {(slot) => {
            const current = slot();
            if (current.kind === "empty") {
              return (
                <EmptySlot
                  index={current.slotIndex}
                  layout={state.layout}
                  fourLayout={state.fourLayout}
                  style={multiRoomSlotStyle(
                    current.slotIndex,
                    state.layout(),
                    state.fourLayout(),
                    state.filled(),
                  )}
                  onAdd={openPicker}
                />
              );
            }

            const entry = current.room;
            const room = () => {
              const value = slot();
              return value.kind === "room" ? value.room : entry;
            };
            return (
              <MultiRoomTile
                api={props.api}
                roomKey={entry.key}
                siteId={entry.siteId}
                roomId={entry.roomId}
                style={multiRoomSlotStyle(
                  slot().slotIndex,
                  state.layout(),
                  state.fourLayout(),
                  state.filled(),
                )}
                slotLabel={() =>
                  multiRoomSlotLabel(
                    slot().slotIndex,
                    state.layout(),
                    state.fourLayout(),
                  )
                }
                title={() => multiRoomEntryTitle(room())}
                userName={() => room().userName}
                cover={() => room().cover}
                volume={() => room().volume}
                muted={() => room().muted}
                main={() => slot().slotIndex === 0}
                filled={state.filled}
                energySaving={state.energySaving}
                syncEpoch={state.syncEpoch}
                swapTargets={() =>
                  multiRoomSwapTargets(
                    state.slots(),
                    state.layout(),
                    state.fourLayout(),
                    slot().slotIndex,
                    state.filled(),
                  )
                }
                onAudio={(volume, muted) =>
                  state.updateAudio(entry.key, volume, muted)
                }
                onSwap={(targetIndex) =>
                  state.swapRooms(slot().slotIndex, targetIndex)
                }
                onRemove={() => state.removeRoom(entry.key)}
                onMetadata={(item) => state.updateMetadata(entry.key, item)}
                onStarted={(started) => state.setStarted(entry.key, started)}
                onFill={() => state.toggleFill(entry.key)}
              />
            );
          }}
        </Each>
      </View>

      <If when={!state.filled()}>
        <View
          testID="multi-room-footer"
          role="region"
          accessibilityLabel="多画面成员"
          class="h-10 shrink-0 flex-row items-center border-t border-border-subtle bg-sidebar/70 px-3"
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-3 overflow-hidden">
            <If when={state.roomCount() > 0}>
              <View
                role="list"
                accessibilityLabel="当前多画面成员"
                class="min-w-0 flex-1 flex-row items-center gap-3 overflow-hidden"
              >
                <Each
                  of={entries().filter((slot) => slot.kind === "room")}
                  key={(slot) =>
                    slot.kind === "room" ? slot.room.key : String(slot.slotIndex)
                  }
                >
                  {(slot) => {
                    const role = () =>
                      slot().slotIndex === 0 ? "主" : `副${slot().slotIndex}`;
                    const name = () =>
                      slot().kind === "room"
                        ? slot().room.userName.trim() || "未知主播"
                        : "";
                    return (
                      <View
                        testID={`multi-room-member:${slot().slotIndex}`}
                        role="group"
                        accessibilityLabel={`${role()}：${name()}`}
                        class="min-w-0 max-w-64 flex-row items-center gap-1"
                      >
                        <Text
                          class={`shrink-0 text-sm font-medium ${
                            slot().slotIndex === 0
                              ? "text-primary"
                              : "text-muted-foreground"
                          }`}
                        >
                          {role()}：
                        </Text>
                        <Text class="min-w-0 truncate text-sm font-medium text-foreground">
                          {name()}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>
        </View>
      </If>

      <MultiRoomPicker
        api={props.api}
        follows={props.follows}
        open={state.pickerOpen}
        onOpenChange={(open) => state.pickerOpen.set(open)}
        layout={state.layout}
        roomCount={state.roomCount}
        activeKeys={activeKeys}
        onAdd={state.addRoom}
      />

      <Dialog
        testID="multi-room-clear-dialog"
        open={state.clearOpen()}
        animation={reduceMotion() ? "none" : "fade"}
        role="alertdialog"
        accessibilityLabel="清空多画面"
        accessibilityDescription={`将关闭全部 ${state.roomCount()} 路直播流。`}
        class="absolute left-1/2 top-1/2 w-[360px] max-w-[92%] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-border bg-popover p-4 shadow-2xl"
        backdropClass="bg-overlay"
        onOpenChange={({ open }) => state.clearOpen.set(open)}
      >
        <View class="gap-3">
          <View class="flex-row items-center gap-2">
            <View class="size-8 items-center justify-center rounded-full bg-destructive/10">
              <Icon name="trash" size={16} tone="destructive" />
            </View>
            <Text role="header" class="text-base font-semibold text-foreground">
              清空多画面
            </Text>
          </View>
          <Text class="text-sm leading-5 text-muted-foreground">
            将关闭全部 {state.roomCount()} 路直播流。
          </Text>
          <View class="flex-row justify-end gap-2">
            <Button
              label="取消"
              size="sm"
              testID="multi-room-clear-cancel"
              onPress={() => state.clearOpen.set(false)}
            />
            <Button
              label="清空"
              variant="danger"
              size="sm"
              testID="multi-room-clear-confirm"
              onPress={() => {
                state.clear();
                state.clearOpen.set(false);
              }}
            />
          </View>
        </View>
      </Dialog>
    </View>
  );
}
