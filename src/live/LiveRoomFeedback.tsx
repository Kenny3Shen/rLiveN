import { cleanup, effect, linkedSignal, Overlay, reduceMotion, signal, Text, View, windowSize, type ViewRef } from "nsh";
import { Toast, ToastManager, type ToastEntry } from "nsh/base";
import { isMobile } from "../shell/device";
import { Icon, IconButton } from "../ui";
import { toastMotion, toastStackMotion } from "../ui/overlayMotion";
import type { LiveRoomPlayback } from "./liveRoomPlayback";

export type LiveRoomFeedbackMessage = {
  kind: "success" | "info" | "error";
  text: string;
  icon?: "clipboard-check" | "check";
};

const TOAST_ID = "live-room";
const TOAST_TIMEOUT_MS = 3200;

export function createLiveRoomFeedback(target: LiveRoomPlayback["target"]) {
  const manager = new ToastManager(toastStackMotion);
  const entry = linkedSignal<ToastEntry | null>(() => { target(); return null; });
  let disposed = false;

  function sync() {
    entry.set(manager.entries()[0] ?? null);
  }

  effect(() => {
    const current = entry();
    if (!current || (current.status === "present" && (current.value as LiveRoomFeedbackMessage).kind === "error")) return;
    const timer = setInterval(() => {
      if (manager.advance().changed) sync();
    }, 50);
    return () => clearInterval(timer);
  });

  cleanup(() => {
    disposed = true;
    manager.dispose();
  });

  function show(message: LiveRoomFeedbackMessage | null) {
    if (disposed) return;
    if (!message) {
      manager.dismissAll();
      entry.set(null);
      return;
    }
    manager.push(TOAST_ID, message, { timeout: message.kind === "error" ? null : TOAST_TIMEOUT_MS });
    sync();
  }

  return {
    entry: () => entry(),
    show,
    dismiss() {
      if (!disposed && manager.dismiss(TOAST_ID)) sync();
    },
  };
}

export function LiveRoomFeedback(props: { feedback: ReturnType<typeof createLiveRoomFeedback> }) {
  const anchor = signal<ViewRef | null>(null);
  return (
    <>
      <View
        ref={anchor.set}
        accessible={false}
        class="pointer-events-none absolute right-3 top-12 size-0"
      />
      <If when={props.feedback.entry()}>
        {(entry) => (
          <Overlay
            anchor={anchor()}
            placement="bottom"
            align="end"
            margin={12}
            class={isMobile ? undefined : "w-[360px]"}
            style={{ pointerEvents: "box-none", width: isMobile ? Math.max(240, windowSize().width - 32) : undefined }}
          >
            <RoomToast entry={entry()} onDismiss={props.feedback.dismiss} />
          </Overlay>
        )}
      </If>
    </>
  );
}

function RoomToast(props: {
  entry: ToastEntry;
  onDismiss: () => void;
}) {
  const feedback = () => props.entry.value as LiveRoomFeedbackMessage;
  const error = () => feedback().kind === "error";
  return (
    <Toast
      testID="live-copy-room-url-feedback"
      transitionStatus={props.entry.status}
      startingClass={reduceMotion() ? undefined : toastMotion.starting}
      endingClass={reduceMotion() ? undefined : toastMotion.ending}
      swipingClass={toastMotion.swiping}
      accessibilityLabel={feedback().text}
      class={`w-full flex-row items-center gap-2.5 rounded-xl border border-media-controls-foreground/16 bg-media-popover px-3 py-2 shadow-lg ${toastMotion.base}`}
      onDismissRequest={props.onDismiss}
    >
      <Icon
        name={feedback().icon ?? (feedback().kind === "success" ? "clipboard-check" : error() ? "circle-alert" : "info")}
        size={16}
        tone={error() ? "destructive" : "primary"}
      />
      <Text class="min-w-0 flex-1 text-sm leading-5 text-media-controls-foreground">
        {feedback().text}
      </Text>
      <If when={error()}>
        <IconButton
          icon="x"
          iconSize={14}
          label="关闭复制提示"
          size="iconXs"
          class="-mr-1 size-7"
          testID="live-copy-room-url-feedback-dismiss"
          onPress={props.onDismiss}
        />
      </If>
    </Toast>
  );
}
