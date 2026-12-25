import { effect, List, signal, Text, untracked, View } from "nsh";
import { currentWindow } from "nsh/desktop";
import type { BlockedVideoAuthor } from "rlive-native";
import { isMobile } from "../shell/device";
import { Badge, Button, IconButton, Sheet } from "../ui";
import {
  blockedVideoAuthors, loadBlockedVideoAuthors, setVideoAuthorBlocked,
  videoAuthorBlockLoadFailed, videoAuthorBlockPending,
} from "../video/blockedVideoAuthors";
import { SettingsEntryListManageButton } from "./SettingsEntryListEditor";
import { SettingsLabel, SettingsRow } from "./SettingsSectionFrame";

function identity(author: BlockedVideoAuthor) {
  return (author.platform === "acfun" ? "AcFun" : "Bilibili") + " UID " + author.authorId;
}

export function BlockedVideoAuthorsRow(props: { onDialogOpenChange: (open: boolean) => void }) {
  const window = currentWindow();
  const open = signal(false);
  const error = signal("");
  const authors = () => blockedVideoAuthors() ?? [];
  effect(() => untracked(() => { void loadBlockedVideoAuthors(); }));

  function show(next: boolean) {
    open.set(next);
    error.set("");
    props.onDialogOpenChange(next);
  }

  async function unblock(author: BlockedVideoAuthor) {
    if (videoAuthorBlockPending()) return;
    error.set("");
    try {
      await setVideoAuthorBlocked(author, false);
    } catch {
      error.set("解除屏蔽失败，请重试。");
    }
  }

  return (
    <>
      <SettingsRow last title={
        <View class="flex-row items-center gap-1.5">
          <SettingsLabel title="屏蔽 UP 主" hint="右键视频卡片可屏蔽作者。仅在本机隐藏其作品，不会取消关注。" />
          <If when={authors().length > 0}><Badge pill tone="secondary" label={String(authors().length)} /></If>
        </View>
      } control={
        <If when={videoAuthorBlockLoadFailed()} else={
          <SettingsEntryListManageButton id="settings-blocked-authors" title="屏蔽 UP 主" disabled={!blockedVideoAuthors()} onPress={() => show(true)} />
        }>
          <Button variant="ghost" size="compact" label="读取失败，重试" accessibilityLabel="重试读取 UP 主屏蔽名单"
            onPress={() => void loadBlockedVideoAuthors()} />
        </If>
      } />
      <Sheet open={open()} side={isMobile ? "bottom" : "right"} accessibilityLabel="已屏蔽的 UP 主"
        onOpenChange={({ open }) => show(open)} closeOnSwipe={isMobile} grabber={isMobile}
        detents={isMobile ? [{ fraction: 0.72 }, "large"] : undefined}
        popupClass={isMobile ? "rounded-t-2xl" : "w-[448px] max-w-[90%] rounded-l-[21.6px]"}>
        <View class="h-full min-h-0 gap-3 p-4">
          <View class="shrink-0 flex-row items-center justify-between gap-2" style={{ paddingRight: window.titleBar().right }}>
            <Text role="header" class="text-base font-medium text-popover-foreground">已屏蔽的 UP 主</Text>
            <IconButton icon="x" size={isMobile ? "touchIcon" : "iconXs"} label="关闭 UP 主屏蔽名单" onPress={() => show(false)} />
          </View>
          <If when={error()}><Text role="alert" class="text-sm text-destructive">{error()}</Text></If>
          <If when={authors().length > 0} else={
            <Text class="py-8 text-center text-sm text-muted-foreground">还没有屏蔽 UP 主</Text>
          }>
            <List each={authors()} keyExtractor={identity} estimatedItemSize={56} class="min-h-0 flex-1" accessibilityLabel="UP 主屏蔽名单">
              {(author) => (
                <View class="min-h-14 flex-row items-center gap-3 border-b border-border-subtle py-2">
                  <View class="min-w-0 flex-1">
                    <Text class="truncate text-sm font-medium text-popover-foreground">{author().name || identity(author())}</Text>
                    <If when={author().name}><Text class="truncate text-xs text-muted-foreground">{identity(author())}</Text></If>
                  </View>
                  <Button size="compact" variant="secondary" label="解除屏蔽" disabled={videoAuthorBlockPending()}
                    accessibilityLabel={"解除屏蔽 " + (author().name || identity(author()))}
                    onPress={() => void unblock(author())} />
                </View>
              )}
            </List>
          </If>
        </View>
      </Sheet>
    </>
  );
}
