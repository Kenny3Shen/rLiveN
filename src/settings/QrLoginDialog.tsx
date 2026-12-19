import { cleanup, Image, Scroll, signal, Text, View } from "nsh";
import type { WebAccountQr } from "rlive-native";
import { Button, Dialog } from "../ui";
import { isMobile } from "../shell/device";

type QrPhase =
  | "loading"
  | "checking"
  | "pending"
  | "scanned"
  | "expired"
  | "poll_error"
  | "confirmed"
  | "unavailable";

function qrError(failure: unknown, fallback: string) {
  const text = failure instanceof Error ? failure.message : String(failure);
  if (text.includes("history_database_missing:")) {
    return "请先在「观看记录」中创建本机数据库。";
  }
  if (/_qr_expired:/.test(text)) return "二维码已过期，请换一张二维码。";
  if (text.includes("bilibili_app_qr_web_account_mismatch")) return "平台仅授权了 App，无法确认与本机 Web 账号一致。请先退出原账号再扫码。";
  if (/bilibili_app_qr_(cookie_invalid|mismatch)/.test(text)) return "平台返回的登录信息不完整或账号不一致，未保存。请换一张二维码。";
  return fallback;
}

export function QrLoginDialog(props: {
  title: string;
  description: string;
  note?: string;
  appName: string;
  actionName: "登录" | "授权";
  dialogTestID: string;
  imageTestID: string;
  statusTestID: string;
  start: () => Promise<WebAccountQr>;
  poll: (handle: string) => Promise<string>;
  commit: (handle: string) => Promise<void>;
  cancel: (handle: string) => Promise<void>;
  onSaved: () => void;
  onClose: () => void;
}) {
  const phase = signal<QrPhase>("loading");
  const image = signal<WebAccountQr | null>(null);
  const busy = signal(false);
  const error = signal<string | null>(null);
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let handle: string | null = null;

  function cancelQr(key: string) {
    void props.cancel(key).catch(() => {});
  }

  function resetQr() {
    generation += 1;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (handle) cancelQr(handle);
    handle = null;
  }

  cleanup(resetQr);

  function nextPoll(current: number) {
    timer = setTimeout(() => {
      timer = null;
      void pollQr(current);
    }, 1800);
  }

  async function startQr() {
    resetQr();
    const current = generation;
    image.set(null);
    phase.set("loading");
    error.set(null);
    try {
      const session = await props.start();
      if (current !== generation) {
        cancelQr(session.handle);
        return;
      }
      handle = session.handle;
      phase.set("checking");
      image.set(session);
      nextPoll(current);
    } catch (failure) {
      if (current !== generation) return;
      phase.set("unavailable");
      error.set(qrError(failure, "未能获取二维码，请检查网络后重试。"));
    }
  }

  async function commitQr(current: number) {
    if (current !== generation || handle === null || busy()) return;
    busy.set(true);
    error.set(null);
    try {
      await props.commit(handle);
      if (current !== generation) return;
      handle = null;
      props.onSaved();
      props.onClose();
    } catch (failure) {
      if (current !== generation) return;
      const expired = /_qr_expired:/.test(
        failure instanceof Error ? failure.message : String(failure),
      );
      if (expired) {
        resetQr();
        image.set(null);
        phase.set("expired");
        busy.set(false);
        return;
      }
      error.set(qrError(failure, `未能保存${props.actionName}，请重试。`));
    } finally {
      if (current === generation) busy.set(false);
    }
  }

  async function pollQr(current: number) {
    if (current !== generation || handle === null) return;
    error.set(null);
    try {
      const status = await props.poll(handle);
      if (current !== generation) return;
      if (status === "confirmed") {
        phase.set("confirmed");
        image.set(null);
        await commitQr(current);
        return;
      }
      if (status === "expired") {
        resetQr();
        image.set(null);
        phase.set("expired");
        return;
      }
      phase.set(status === "scanned" ? "scanned" : "pending");
      nextPoll(current);
    } catch (failure) {
      if (current !== generation) return;
      phase.set("poll_error");
      error.set(qrError(failure, "暂时无法检查扫码状态，请检查网络后重试。"));
    }
  }

  function qrMessage() {
    switch (phase()) {
      case "loading":
        return "正在获取二维码";
      case "checking":
        return "正在连接服务，可以先扫码";
      case "pending":
        return `请使用${props.appName} App 扫码${props.actionName}`;
      case "scanned":
        return `已扫码，请在手机上确认${props.actionName}`;
      case "expired":
        return "二维码已过期，请换一张二维码";
      case "confirmed":
        return `手机已确认${props.actionName}`;
      default:
        return undefined;
    }
  }

  function close() {
    if (busy()) return;
    resetQr();
    props.onClose();
  }

  void startQr();

  const body = (
    <View class="gap-3 p-4">
      <Text
        role="header"
        accessibilityLevel={2}
        class="text-base font-medium leading-6 text-foreground"
      >
        {props.title}
      </Text>
      <Text class="text-sm leading-5 text-muted-foreground">{props.description}</Text>
      <View class="items-center gap-3">
        <If when={image()}>
          {(current) => (
            <Image
              testID={props.imageTestID}
              src={current().imageSrc}
              accessibilityLabel={`${props.title}二维码`}
              class="size-52 object-contain"
              fadeDuration={0}
              onError={() => {
                resetQr();
                image.set(null);
                phase.set("unavailable");
                error.set("未能显示二维码，请换一张二维码。");
              }}
            />
          )}
        </If>
        <If when={qrMessage()}>
          <Text
            testID={props.statusTestID}
            accessibilityLiveRegion="polite"
            class="text-sm leading-5 text-muted-foreground"
          >
            {qrMessage()}
          </Text>
        </If>
      </View>
      <If when={props.note}>
        <Text class="text-sm leading-5 text-muted-foreground">{props.note}</Text>
      </If>
      <If when={error()}>
        <Text
          role="alert"
          accessibilityLiveRegion="polite"
          class="text-sm leading-5 text-destructive"
        >
          {error()}
        </Text>
      </If>
    </View>
  );

  return (
    <Dialog
      open
      testID={props.dialogTestID}
      role="dialog"
      accessibilityLabel={props.title}
      backdropClass="bg-overlay backdrop-blur-xs"
      class={`m-auto w-[416px] max-w-full flex-col overflow-hidden rounded-[16.8px] ${isMobile ? "h-[544px] max-h-[90%] max-w-[92%]" : ""}`}
      closeOnBackdropPress={false}
      closeOnEscape={!busy()}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <If when={isMobile} else={body}>
        <Scroll class="min-h-0 flex-1">{body}</Scroll>
      </If>
      <View
        class="flex-row flex-wrap justify-end gap-2 border-t border-border bg-muted/50 p-4"
      >
        <Button
          label="取消"
          size="sm"
          disabled={busy()}
          testID="account-dialog-cancel"
          onPress={close}
        />
        <If when={phase() !== "loading"}>
          <If when={phase() !== "confirmed"}>
            <Button
              label="换一张"
              size="sm"
              testID="account-qr-refresh"
              onPress={() => void startQr()}
            />
          </If>
          <If when={phase() === "poll_error"}>
            <Button
              label="继续检查"
              size="sm"
              variant="primary"
              onPress={() => {
                phase.set("checking");
                void pollQr(generation);
              }}
            />
          </If>
          <If when={phase() === "confirmed"}>
            <Button
              label={busy() ? "正在保存" : "重试保存"}
              size="sm"
              variant="primary"
              loading={busy()}
              onPress={() => void commitQr(generation)}
            />
          </If>
        </If>
      </View>
    </Dialog>
  );
}
