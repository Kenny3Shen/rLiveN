import { cleanup, resource, signal, Text, View } from "nsh";
import { Dialog } from "nsh/base";
import { BilibiliTv, type BilibiliTvProfile } from "rlive-native";
import { Button } from "../ui";
import { SiteLogo } from "../ui/SiteLogo";
import { QrLoginDialog } from "./QrLoginDialog";
import { SettingsRow } from "./SettingsSectionFrame";

function expiryDate(value: number | null | undefined): string | null {
  if (!value || value <= 0) return null;
  const date = new Date(value * 1000);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

function tvStatus(profile: BilibiliTvProfile | undefined): string {
  if (!profile) return "未授权";
  if (!profile.hasToken) return "未授权";
  switch (profile.status) {
    case "valid":
      return "已授权";
    case "expired":
      return "授权已失效，请重新扫码";
    case "unknown":
      return "已保存，暂无法验证";
    default:
      return "已保存，暂无法验证";
  }
}

function tvMeta(profile: BilibiliTvProfile | undefined): string | null {
  if (!profile?.hasToken) return null;
  const parts: string[] = [];
  if (profile.mid) parts.push(`UID ${profile.mid}`);
  const expiry = expiryDate(profile.expiresAt);
  if (expiry) parts.push(`${expiry}到期`);
  return parts.length > 0 ? parts.join("，") : null;
}

function tvError(failure: unknown, fallback: string): string {
  const text = failure instanceof Error ? failure.message : String(failure);
  if (text.includes("history_database_missing:")) {
    return "请先在「观看记录」中创建本机数据库。";
  }
  if (/_qr_expired:/.test(text)) return "二维码已过期，请换一张二维码。";
  return fallback;
}

export function BilibiliTvAccountRow(props: {
  onDialogOpenChange: (open: boolean) => void;
  onAuthorizationChanged?: () => void;
}) {
  const revision = signal(0);
  const profile = resource(revision, () => BilibiliTv.getProfile());
  const dialog = signal<"qr" | "clear" | null>(null);
  const busy = signal(false);
  const actionError = signal<string | null>(null);
  const notice = signal<string | null>(null);
  let disposed = false;

  cleanup(() => {
    disposed = true;
    props.onDialogOpenChange(false);
  });

  function setDialog(next: "qr" | "clear" | null) {
    dialog.set(next);
    props.onDialogOpenChange(next !== null);
  }

  function refresh() {
    revision.update((value) => value + 1);
  }

  function openQr() {
    if (busy()) return;
    actionError.set(null);
    notice.set(null);
    setDialog("qr");
  }

  function openClear() {
    if (busy()) return;
    actionError.set(null);
    notice.set(null);
    setDialog("clear");
  }

  async function clearAuthorization() {
    if (busy()) return;
    busy.set(true);
    actionError.set(null);
    try {
      await BilibiliTv.clear();
      props.onAuthorizationChanged?.();
      if (disposed) return;
      setDialog(null);
      notice.set("已移除 Bilibili TV 授权。");
      refresh();
    } catch (failure) {
      if (!disposed) {
        actionError.set(tvError(failure, "移除授权失败，请检查本机数据库后重试。"));
      }
    } finally {
      if (!disposed) busy.set(false);
    }
  }

  async function commitQr(handle: string) {
    await BilibiliTv.commitQr(handle);
    props.onAuthorizationChanged?.();
  }

  function statusText() {
    if (profile.state() === "errored") return "无法读取本机授权状态";
    if (profile.loading() && profile() === undefined) return "正在检查授权状态";
    return tvStatus(profile());
  }

  const destructive = () => profile.state() === "errored" || profile()?.status === "expired";

  return (
    <>
      <SettingsRow
        testID="account-bilibili-tv-row"
        compact
        title={
          <View class="min-w-0 flex-row items-center gap-3">
            <SiteLogo siteId="bilibili" />
            <View class="min-w-0 flex-1 gap-0.5">
              <Text class="shrink-0 text-sm font-medium leading-5 text-foreground">
                Bilibili TV 账号
              </Text>
              <Text
                testID="account-bilibili-tv-status"
                accessibilityLiveRegion="polite"
                class={`text-sm leading-5 ${destructive() ? "text-destructive" : "text-muted-foreground"}`}
              >
                {statusText()}
              </Text>
              <If when={tvMeta(profile())}>
                {(meta) => <Text class="text-sm leading-5 text-muted-foreground">{meta()}</Text>}
              </If>
              <Text class="text-sm leading-5 text-muted-foreground">
                仅用于个性化直播推荐，不替换 Web Cookie。
              </Text>
              <If when={notice()}>
                {(message) => (
                  <Text
                    accessibilityLiveRegion="polite"
                    class="text-sm leading-5 text-muted-foreground"
                  >
                    {message()}
                  </Text>
                )}
              </If>
              <If when={actionError()}>
                {(message) => (
                  <Text
                    role="alert"
                    accessibilityLiveRegion="polite"
                    class="text-sm leading-5 text-destructive"
                  >
                    {message()}
                  </Text>
                )}
              </If>
            </View>
          </View>
        }
        control={
          <View class="flex-row items-center gap-2">
            <If when={profile.state() === "errored" || profile()?.status === "unknown"}>
              <Button
                label="重试检查"
                size="compact"
                variant="ghost"
                accessibilityLabel="重新检查 Bilibili TV 授权状态"
                testID="account-bilibili-tv-retry"
                onPress={refresh}
              />
            </If>
            <Button
              label={profile()?.hasToken ? "重新扫码" : "扫码授权"}
              size="compact"
              disabled={busy() || profile.loading()}
              accessibilityLabel={
                profile()?.hasToken ? "重新扫码授权 Bilibili TV" : "扫码授权 Bilibili TV"
              }
              testID="account-bilibili-tv-scan"
              onPress={openQr}
            />
            <If when={profile()?.hasToken}>
              <Button
                label="移除授权"
                size="compact"
                variant="ghost"
                disabled={busy()}
                accessibilityLabel="移除 Bilibili TV 授权"
                testID="account-bilibili-tv-clear"
                onPress={openClear}
              />
            </If>
          </View>
        }
      />
      <If when={dialog() === "qr"}>
        <QrLoginDialog
          title="Bilibili TV 扫码授权"
          description="请使用哔哩哔哩 App 扫描二维码，并在手机上确认授权。"
          appName="哔哩哔哩"
          actionName="授权"
          dialogTestID="account-bilibili-tv-qr-dialog"
          imageTestID="account-bilibili-tv-qr-image"
          statusTestID="account-bilibili-tv-qr-status"
          start={() => BilibiliTv.startQr()}
          poll={(handle) => BilibiliTv.pollQr(handle)}
          commit={commitQr}
          cancel={(handle) => BilibiliTv.cancelQr(handle)}
          onSaved={() => {
            actionError.set(null);
            notice.set("TV 授权已保存。");
            refresh();
          }}
          onClose={() => setDialog(null)}
        />
      </If>
      <If when={dialog() === "clear"}>
        <Dialog
          open
          testID="account-bilibili-tv-clear-dialog"
          role="alertdialog"
          accessibilityLabel="移除 Bilibili TV 授权"
          animation="none"
          backdropClass="bg-overlay backdrop-blur-xs"
          class="absolute left-1/2 top-1/2 w-[416px] max-w-full -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[16.8px] border border-border bg-popover shadow-lg"
          closeOnBackdropPress={false}
          closeOnEscape={!busy()}
          onOpenChange={({ open }) => {
            if (!open && !busy()) setDialog(null);
          }}
        >
          <View class="gap-3 p-4">
            <Text
              role="header"
              accessibilityLevel={2}
              class="text-base font-medium leading-6 text-foreground"
            >
              移除 Bilibili TV 授权？
            </Text>
            <Text class="text-sm leading-5 text-muted-foreground">
              移除后，个性化直播推荐将不再使用此授权。之后可以重新扫码授权。
            </Text>
            <If when={actionError()}>
              {(message) => (
                <Text
                  role="alert"
                  accessibilityLiveRegion="polite"
                  class="text-sm leading-5 text-destructive"
                >
                  {message()}
                </Text>
              )}
            </If>
          </View>
          <View class="flex-row justify-end gap-2 border-t border-border bg-muted/50 p-4">
            <Button
              label="取消"
              size="sm"
              disabled={busy()}
              testID="account-dialog-cancel"
              onPress={() => setDialog(null)}
            />
            <Button
              label={busy() ? "正在移除" : "确认移除"}
              size="sm"
              variant="danger"
              loading={busy()}
              testID="account-dialog-submit"
              onPress={() => void clearAuthorization()}
            />
          </View>
        </Dialog>
      </If>
    </>
  );
}
