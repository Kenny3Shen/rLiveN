import { cleanup, context, effect, Overlay, platform, reduceMotion, signal, Text, type JSX } from "nsh";
import { Toast, ToastManager, ToastStack, type ToastEntry } from "nsh/base";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import { toastMotion, toastStackMotion } from "./overlayMotion";
import { popupClass } from "./styles";

type Feedback = {
  kind: "success" | "error" | "info";
  text: string;
  progress?: () => { completed: number; total: number } | null;
  retry?: () => void;
  retryLabel?: string;
};

type Notice = Feedback & { testID: string };
type Notify = (id: string, message: Notice | null) => void;
const Notifications = context<Notify | null>(null);

function persistent(message: Feedback) {
  return Boolean(message.retry || message.progress);
}

export function useFeedback(id: string, ids: Partial<Record<Feedback["kind"], string>> = {}) {
  const notify = Notifications();
  let disposed = false;
  cleanup(() => {
    disposed = true;
    if (notify) queueMicrotask(() => notify(id, null));
  });
  return (feedback: Feedback | null) => {
    if (disposed || !notify) return;
    const message = feedback && { ...feedback, testID: ids[feedback.kind] ?? id + "-" + feedback.kind };
    queueMicrotask(() => {
      if (!disposed) notify(id, message);
    });
  };
}

export function FeedbackToasts(props: { children?: JSX.Element }) {
  const manager = new ToastManager(toastStackMotion);
  const notices = new Map<string, Notice>();
  const entries = signal<(ToastEntry & { notice: Notice })[]>([]);
  let expanded = false;
  let disposed = false;

  function sync() {
    entries.set(manager.visible(3).map((entry) => ({ ...entry, notice: notices.get(entry.id)! })));
    if (manager.isEmpty()) expanded = false;
  }

  function dismiss(id: string) {
    if (!disposed && manager.dismiss(id)) sync();
  }

  const notify: Notify = (id, message) => {
    if (disposed) return;
    if (!message) return dismiss(id);
    notices.set(id, message);
    manager.push(id, id, {
      timeout: persistent(message) ? null : message.kind === "error" || message.text.length > 30 ? 8000 : 3200,
    });
    sync();
  };

  effect(() => {
    if (!entries().some((entry) => entry.status !== "present" || !persistent(entry.notice))) return;
    const timer = setInterval(() => {
      const result = manager.advance(expanded);
      for (const entry of result.removed) notices.delete(entry.id);
      if (result.changed) sync();
    }, 50);
    return () => clearInterval(timer);
  });

  cleanup(() => {
    disposed = true;
    manager.dispose();
  });

  return (
    <Notifications.Provider value={notify}>
      {props.children}
      <If when={entries().length > 0}>
        <Overlay class={platform.desktop ? "top-12 right-4 w-96" : "inset-x-4 bottom-24"} style={{ pointerEvents: "box-none" }}>
          <ToastStack
            placement={platform.desktop ? "topRight" : "bottomCenter"}
            motion={toastStackMotion}
            onExpandedChange={(event) => { expanded = event.expanded; }}
            onCancel={() => {
              const latest = entries().findLast((entry) => entry.status !== "ending");
              if (latest) dismiss(latest.id);
            }}
          >
            <Each of={entries()} key={(entry) => entry.id}>
              {(entry) => {
                const message = () => entry().notice;
                const label = () => {
                  const progress = message().progress?.();
                  return progress ? `${message().text} ${progress.completed}/${progress.total}` : message().text;
                };
                const error = () => message().kind === "error";
                const close = () => dismiss(entry().id);
                return (
                  <Toast
                    testID={message().testID}
                    role={error() ? "alert" : "status"}
                    accessibilityLabel={label()}
                    transitionStatus={entry().status}
                    startingClass={reduceMotion() ? undefined : toastMotion.starting}
                    endingClass={reduceMotion() ? undefined : toastMotion.ending}
                    swipingClass={toastMotion.swiping}
                    onDismissRequest={close}
                    class={`${popupClass} w-full flex-row items-center gap-2.5 px-3 py-2 ${toastMotion.base}`}
                  >
                    <Icon name={error() ? "circle-alert" : message().kind === "success" ? "check" : "info"}
                      size={16} tone={error() ? "destructive" : "foreground"} />
                    <Text class="min-w-0 flex-1 text-sm leading-5 text-popover-foreground">{label()}</Text>
                    <If when={message().retry}>
                      <Button label="重试" size="compact" testID={entry().id + "-retry"}
                        accessibilityLabel={message().retryLabel ?? "重试"}
                        disabled={entry().status === "ending"}
                        onPress={() => {
                          const retry = message().retry;
                          close();
                          retry?.();
                        }} />
                    </If>
                    <IconButton icon="x" size="iconXs" iconSize={14} label="关闭提示"
                      testID={entry().id + "-dismiss"} onPress={close} />
                  </Toast>
                );
              }}
            </Each>
          </ToastStack>
        </Overlay>
      </If>
    </Notifications.Provider>
  );
}
