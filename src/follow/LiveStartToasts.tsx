import { cleanup, Overlay, reduceMotion, signal, Text, View } from "nsh";
import { Toast, ToastManager, ToastStack, type ToastEntry } from "nsh/base";
import { currentWindow } from "nsh/desktop";
import type { LiveRoomTarget } from "../live/types";
import { Button, Icon, IconButton } from "../ui";
import { toastMotion, toastStackMotion } from "../ui/overlayMotion";
import type { LiveStartNotice } from "./liveStartNotifications";

const DESCRIPTION = "你关注的主播正在直播。";
const LIVE_START_TIMEOUT_MS = 4000;
const BILIBILI_TV_EXPIRED_TIMEOUT_MS = 8000;
const VIEW_LIMIT = 3;
const BILIBILI_TV_EXPIRED_ID = "bilibili-tv-expired";

type BilibiliTvExpiredNotice = {
  kind: "bilibili-tv-expired";
  id: string;
  title: string;
  description: string;
};

function isLiveStartNotice(value: unknown): value is LiveStartNotice {
  return typeof value === "object" && value !== null && "target" in value;
}

export function createLiveStartToasts() {
  const manager = new ToastManager(toastStackMotion);
  const entries = signal<ToastEntry[]>([]);
  const expanded = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule() {
    if (manager.isEmpty()) expanded.set(false);
    else if (timer === undefined) timer = setTimeout(advance, 50);
  }

  function advance() {
    timer = undefined;
    if (manager.advance(expanded()).changed) entries.set(manager.visible(VIEW_LIMIT));
    schedule();
  }

  function sync() {
    entries.set(manager.visible(VIEW_LIMIT));
    schedule();
  }

  function dismiss(id: string) {
    if (manager.dismiss(id)) sync();
  }

  cleanup(() => {
    if (timer !== undefined) clearTimeout(timer);
    manager.dispose();
  });

  return {
    show(notice: LiveStartNotice) {
      manager.push(notice.id, notice, { timeout: LIVE_START_TIMEOUT_MS });
      sync();
    },
    showBilibiliTvExpired() {
      manager.push(
        BILIBILI_TV_EXPIRED_ID,
        {
          kind: "bilibili-tv-expired",
          id: BILIBILI_TV_EXPIRED_ID,
          title: "Bilibili TV 授权已失效",
          description: "个性化直播推荐已不可用。请前往「设置 → 账号与权限 → 平台账号」重新扫码。",
        } satisfies BilibiliTvExpiredNotice,
        { timeout: BILIBILI_TV_EXPIRED_TIMEOUT_MS },
      );
      sync();
    },
    dismiss,
    dismissBilibiliTvExpired() {
      dismiss(BILIBILI_TV_EXPIRED_ID);
    },
    dismissAll() {
      let changed = false;
      for (const entry of manager.entries()) {
        if (isLiveStartNotice(entry.value) && manager.dismiss(entry.id)) changed = true;
      }
      if (changed) sync();
    },
    dismissLatest() {
      const current = entries().findLast((entry) => entry.status !== "ending");
      if (current) dismiss(current.id);
    },
    entries,
    setExpanded: expanded.set,
  };
}

export function LiveStartToasts(props: {
  toasts: ReturnType<typeof createLiveStartToasts>;
  onWatch: (target: LiveRoomTarget) => void;
}) {
  const window = currentWindow();
  return (
    <If when={props.toasts.entries().length > 0}>
      <Overlay
        class={`right-4 w-96 ${window.state()?.mode === "fullScreen" ? "bottom-24" : "bottom-4"}`}
        style={{ pointerEvents: "box-none" }}
      >
        <ToastStack
          placement="bottomRight"
          motion={toastStackMotion}
          onExpandedChange={({ expanded }) => props.toasts.setExpanded(expanded)}
          onCancel={props.toasts.dismissLatest}
        >
          <Each of={props.toasts.entries()} key={(entry) => entry.id}>
            {(entry) => {
              const dismiss = () => props.toasts.dismiss(entry().id);
              const tvExpired = () => entry().id === BILIBILI_TV_EXPIRED_ID;
              const liveNotice = () => entry().value as LiveStartNotice;
              const tvNotice = () => entry().value as BilibiliTvExpiredNotice;
              const description = () => (tvExpired() ? tvNotice().description : DESCRIPTION);
              const accessibilityLabel = () =>
                tvExpired()
                  ? `${tvNotice().title}。${tvNotice().description}`
                  : `${liveNotice().title}。${DESCRIPTION}`;
              return (
                <Toast
                  testID={tvExpired() ? "bilibili-tv-expired-notice" : undefined}
                  transitionStatus={entry().status}
                  startingClass={reduceMotion() ? undefined : toastMotion.starting}
                  endingClass={reduceMotion() ? undefined : toastMotion.ending}
                  swipingClass={toastMotion.swiping}
                  accessibilityLabel={accessibilityLabel()}
                  class={`w-full flex-row items-start gap-3 rounded-xl border border-border bg-popover p-3.5 shadow-lg ${toastMotion.base}`}
                  onDismissRequest={dismiss}
                >
                  <Icon
                    name={tvExpired() ? "circle-alert" : "info"}
                    size={16}
                    tone={tvExpired() ? "destructive" : "primary"}
                  />
                  <View class={`min-w-0 flex-1 ${tvExpired() ? "gap-1" : "gap-0.5"}`}>
                    <Text class="text-sm font-medium leading-5 text-popover-foreground">
                      {tvExpired() ? tvNotice().title : liveNotice().title}
                    </Text>
                    <Text
                      class={
                        tvExpired()
                          ? "text-sm leading-5 text-muted-foreground"
                          : "text-xs leading-[19.5px] text-muted-foreground"
                      }
                    >
                      {description()}
                    </Text>
                    <If when={!tvExpired()}>
                      <Button
                        variant="secondary"
                        size="compact"
                        class="mt-2 self-start bg-transparent"
                        onPress={() => {
                          dismiss();
                          props.onWatch(liveNotice().target);
                        }}
                      >
                        <Text class="text-[12.8px] font-medium text-foreground">观看</Text>
                      </Button>
                    </If>
                  </View>
                  <IconButton
                    icon="x"
                    iconSize={14}
                    label={tvExpired() ? "关闭提醒" : "关闭通知"}
                    size="iconXs"
                    class="-mr-1 -mt-1 size-7"
                    testID={tvExpired() ? "bilibili-tv-expired-dismiss" : undefined}
                    onPress={dismiss}
                  />
                </Toast>
              );
            }}
          </Each>
        </ToastStack>
      </Overlay>
    </If>
  );
}
