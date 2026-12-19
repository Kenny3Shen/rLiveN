import { cleanup, Scroll, signal, Text, View, windowSize } from "nsh";
import { Accounts, BilibiliTv } from "rlive-native";
import { SITE_LABELS } from "../shared/siteId";
import { Button, Dialog, Input } from "../ui";
import { isMobile } from "../shell/device";
import { QrLoginDialog } from "./QrLoginDialog";
import type { AccountSite } from "./AccountSettingsSection";

export type AccountEditor = {
  site: AccountSite;
  mode: "qr" | "manual" | "clear";
  onSaved: (message: string) => void;
};

function accountError(failure: unknown, fallback: string) {
  const text = failure instanceof Error ? failure.message : String(failure);
  if (text.includes("history_database_missing:")) return "请先在「观看记录」中创建本机数据库。";
  if (text.includes("account_invalid_cookie:")) return "请粘贴单行的完整 Cookie。";
  if (/_qr_expired:/.test(text)) return "二维码已过期，请换一张二维码。";
  return fallback;
}

export function AccountDialog(props: { editor: AccountEditor; onClose: () => void }) {
  const site = props.editor.site;
  const bilibili = site === "bilibili";
  const mode = props.editor.mode;
  const siteName = SITE_LABELS[site]!;
  const title = `${siteName}${mode === "manual" ? " Cookie" : "账号"}`;
  const draft = signal("");
  const busy = signal(false);
  const error = signal<string | null>(null);
  let generation = 0;

  cleanup(() => {
    generation += 1;
  });

  function complete(message: string) {
    props.editor.onSaved(message);
    props.onClose();
  }

  async function submitCookie() {
    if (busy() || (mode === "manual" && !draft().trim())) return;
    const current = generation;
    busy.set(true);
    error.set(null);
    try {
      if (mode === "manual") {
        await Accounts.saveCookie(site, draft());
        draft.set("");
      } else if (bilibili) {
        await BilibiliTv.clear();
      } else {
        await Accounts.clearCookie(site);
      }
      if (current === generation)
        complete(mode === "manual" ? "Cookie 已保存" : "已退出本机登录");
    } catch (failure) {
      if (current === generation)
        error.set(accountError(failure, "账号修改未保存，请检查本机数据库后重试。"));
    } finally {
      if (current === generation) busy.set(false);
    }
  }

  function close() {
    if (busy()) return;
    draft.set("");
    props.onClose();
  }

  if (mode === "qr") {
    let saved = "扫码登录已保存";
    return (
      <QrLoginDialog
        title={`${siteName}扫码登录`}
        description={`请使用${siteName} App 扫描二维码，并在手机上确认登录。`}
        note={bilibili ? "一次扫码请求 Web 和 App 登录，用于观看、发送弹幕及直播和视频推荐。" : undefined}
        appName={siteName}
        actionName="登录"
        dialogTestID={`account-${site}-qr-dialog`}
        imageTestID={`account-${site}-qr-image`}
        statusTestID={`account-${site}-qr-status`}
        start={() => bilibili ? BilibiliTv.startQr() : Accounts.startQr(site)}
        poll={(handle) => bilibili ? BilibiliTv.pollQr(handle) : Accounts.pollQr(site, handle)}
        commit={async (handle) => {
          if (!bilibili) return Accounts.commitQr(site, handle);
          saved = await BilibiliTv.commitQr(handle)
            ? "Web 和 App 登录已保存。"
            : "平台仅授权了 App，Web 登录未变更。可手动输入 Web Cookie。";
        }}
        cancel={(handle) => bilibili ? BilibiliTv.cancelQr(handle) : Accounts.cancelQr(site, handle)}
        onSaved={() => props.editor.onSaved(saved)}
        onClose={props.onClose}
      />
    );
  }

  const compact = () => isMobile && mode === "manual" && windowSize().width >= 500 && windowSize().height < 500;
  const body = (
    <View class={compact() ? "gap-1 p-2" : "gap-3 p-4"}>
      <Text
        role="header"
        accessibilityLevel={2}
        class="text-base font-medium leading-6 text-foreground"
      >
        {mode === "clear" ? `移除${siteName}本机账号？` : compact() && bilibili ? "哔哩哔哩 Web Cookie" : title}
      </Text>
      <If when={mode === "manual"}>
        <If when={!compact()}>
          <Text class="text-sm leading-5 text-muted-foreground">
            {bilibili ? "请粘贴网页端的完整 Cookie。仅更新 Web 登录，App 授权保持不变。" : "请粘贴网页端的完整 Cookie。保存后将替换原有 Cookie。"}
          </Text>
        </If>
        <Input
          testID={`account-${site}-cookie-input`}
          accessibilityLabel={`${siteName} Cookie`}
          masked
          autoComplete="off"
          autoCorrect={false}
          autoCapitalize="none"
          autoFocus
          readonly={busy()}
          value={draft()}
          onChange={({ value }) => draft.set(value)}
          onSubmit={() => void submitCookie()}
          class={`rounded-(--radius) border border-input bg-background px-2.5 text-foreground focus-visible:ring-2 focus-visible:ring-ring ${isMobile ? "min-h-12 text-base" : "h-8 text-sm"}`}
        />
      </If>
      <If when={mode === "clear"}>
        <Text class="text-sm leading-5 text-muted-foreground">
          {bilibili ? "将同时移除本机的 Web 和 App 登录，不影响浏览器或手机上的账号。" : "只删除本机保存的 Cookie，不退出浏览器或手机上的账号。"}
        </Text>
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
      testID={`account-${site}-${mode}-dialog`}
      role={mode === "clear" ? "alertdialog" : "dialog"}
      accessibilityLabel={title}
      backdropClass="bg-overlay backdrop-blur-xs"
      class={compact()
        ? "mx-auto h-24 w-[640px] max-w-[86%] flex-row items-center overflow-hidden rounded-[16.8px]"
        : `m-auto w-[416px] max-w-full flex-col overflow-hidden rounded-[16.8px] ${isMobile ? "h-72 max-h-[90%] max-w-[92%]" : ""}`}
      style={compact() ? { marginTop: 4 } : undefined}
      closeOnBackdropPress={false}
      closeOnEscape={!busy()}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <If when={isMobile} else={body}>
        <Scroll class="min-h-0 min-w-0 flex-1 self-stretch">{body}</Scroll>
      </If>
      <View
        class={compact() ? "shrink-0 flex-row gap-2 pr-2" : "flex-row flex-wrap justify-end gap-2 border-t border-border bg-muted/50 p-4"}
      >
        <Button
          label="取消"
          size="sm"
          disabled={busy()}
          testID="account-dialog-cancel"
          onPress={close}
        />
        <If when={mode === "manual" || mode === "clear"}>
          <Button
            label={busy() ? "正在保存" : mode === "manual" ? "保存 Cookie" : "确认移除"}
            size="sm"
            variant={mode === "clear" ? "danger" : "primary"}
            loading={busy()}
            disabled={mode === "manual" && !draft().trim()}
            testID="account-dialog-submit"
            onPress={() => void submitCookie()}
          />
        </If>
      </View>
    </Dialog>
  );
}
