import { cleanup, Image, Scroll, signal, Text, View } from "nsh";
import { ProfileQr, type ImportedProfileSummary } from "rlive-native";
import { siteLabel } from "../shared/siteId";
import { isMobile } from "../shell/device";
import { Button, Dialog, Switch } from "../ui";
import type { SecureLanSource } from "./LanSyncSettingsSection";
import { settingsSwitchStyle } from "./SettingsSectionFrame";

export type TransferSource = { kind: "qr" } | SecureLanSource;

type Phase = "config" | "preparing" | "waiting" | "sending" | "sent" | "receiving" | "confirm" | "importing" | "error";

export function ProfileQrDialog(props: {
  source: TransferSource;
  onClose: () => void;
  onImported: (result: ImportedProfileSummary, sites: string[]) => Promise<void>;
  formatError: (cause: unknown) => string;
}) {
  const source = props.source;
  const manual = source.kind === "lan";
  const title = manual ? "接收局域网配置" : isMobile ? "扫描配置二维码" : "迁移配置到手机";
  const phase = signal<Phase>(manual || isMobile ? "receiving" : "config");
  const includeCookies = signal(false);
  const imageSrc = signal("");
  const cookieSites = signal<string[]>([]);
  const error = signal("");
  const confirming = () => phase() === "confirm" || phase() === "importing";
  const editable = () => phase() === "config" || phase() === "error";
  let disposed = false;
  let transferId: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function release() {
    if (timer !== undefined) clearTimeout(timer);
    if (transferId !== null) ProfileQr.cancel(transferId);
    transferId = null;
  }

  cleanup(() => {
    disposed = true;
    release();
  });

  function close() {
    if (phase() !== "importing") props.onClose();
  }

  function fail(message: string) {
    release();
    imageSrc.set("");
    includeCookies.set(false);
    error.set(message);
    phase.set("error");
  }

  async function watchSend(id: number) {
    try {
      const status = await ProfileQr.status(id);
      if (disposed || transferId !== id) return;
      if (status === "waiting" || status === "sending") {
        phase.set(status);
        timer = setTimeout(() => void watchSend(id), 500);
      } else if (status === "sent") {
        transferId = null;
        phase.set("sent");
        imageSrc.set("");
      } else {
        fail(status === "expired" ? "二维码已过期，请重新生成。" : "传输中断，请重新生成二维码。");
      }
    } catch (cause) {
      if (!disposed && transferId === id) fail(props.formatError(cause));
    }
  }

  async function generate() {
    if (!editable()) return;
    phase.set("preparing");
    try {
      const result = await ProfileQr.start(includeCookies());
      if (disposed) return ProfileQr.cancel(result.id);
      transferId = result.id;
      imageSrc.set(result.imageSrc);
      phase.set("waiting");
      void watchSend(result.id);
    } catch (cause) {
      if (!disposed) fail(props.formatError(cause));
    }
  }

  async function receive() {
    phase.set("receiving");
    try {
      const preview = source.kind === "lan"
        ? await ProfileQr.receiveLan(source.address, source.code)
        : await ProfileQr.scan();
      if (!preview) {
        if (!disposed) close();
        return;
      }
      if (disposed) return ProfileQr.cancel(preview.id);
      transferId = preview.id;
      cookieSites.set(preview.cookieSites);
      phase.set("confirm");
      timer = setTimeout(() => fail(manual ? "配置已失效，请重新配对。" : "配置已失效，请重新扫码。"), 120_000);
    } catch (cause) {
      if (!disposed) fail(props.formatError(cause));
    }
  }

  async function confirmImport() {
    if (phase() !== "confirm" || transferId === null) return;
    if (timer !== undefined) clearTimeout(timer);
    const id = transferId;
    transferId = null;
    phase.set("importing");
    let result: ImportedProfileSummary;
    try {
      result = await ProfileQr.confirm(id, includeCookies());
    } catch (cause) {
      if (!disposed) fail(`导入失败：${props.formatError(cause)}`);
      return;
    }
    if (disposed) return;
    await props.onImported(result, includeCookies() ? cookieSites() : []);
    props.onClose();
  }

  if (manual || isMobile) void receive();

  const body = (
    <View class="gap-3 p-4">
      <Text role="header" accessibilityLevel={2} class="text-base font-medium leading-6 text-foreground">
        {confirming() ? "确认导入配置" : title}
      </Text>
      <If when={!manual && !isMobile && editable()}>
        <Text class="text-sm leading-5 text-muted-foreground">
          在同一局域网内加密发送关注、分组、历史和通用设置。二维码仅限使用一次，两分钟内有效。
        </Text>
        <View class="flex-row items-center justify-between gap-3">
          <Text class="text-sm font-medium leading-5 text-foreground">包含 Web Cookie</Text>
          <Switch
            testID="qr-profile-include-cookies"
            checked={includeCookies()}
            accessibilityLabel="包含 Web Cookie"
            {...settingsSwitchStyle}
            onChange={({ checked }) => includeCookies.set(checked)}
          />
        </View>
      </If>
      <If when={phase() === "waiting"}>
        <View class="items-center">
          <Image
            testID="qr-profile-image"
            src={imageSrc()}
            accessibilityLabel="桌面端配置二维码"
            class="size-60 object-contain"
            fadeDuration={0}
            onError={() => fail("无法显示二维码，请重新生成。")}
          />
        </View>
      </If>
      <If when={!manual && !isMobile && (editable() || phase() === "waiting")}>
        <Text class="text-sm leading-5 text-foreground">
          {includeCookies() ? "扫码者可获得你的网页登录凭据。请只用自己的手机扫码，不要截图或分享。" : "请只用自己的手机扫码，不要截图或分享。"}
        </Text>
      </If>
      <If when={!editable() && !confirming()}>
        <Text testID="qr-profile-send-status" accessibilityLiveRegion="polite" class="text-sm leading-5 text-muted-foreground">
          {phase() === "waiting" ? "请在手机端「数据管理」中点「扫描二维码」，两分钟内有效。"
            : phase() === "sending" ? "正在加密发送，请保持连接。"
            : phase() === "sent" ? "已发送，请在手机上确认导入。"
            : phase() === "preparing" ? "正在生成二维码…"
            : manual ? "正在接收并校验加密配置…" : "正在等待扫码并校验配置…"}
        </Text>
      </If>
      <If when={confirming()}>
        <Text class="text-sm leading-5 text-muted-foreground">将合并关注、分组、历史和通用设置。请在两分钟内确认。</Text>
        <If when={cookieSites().length > 0} else={
          <Text class="text-sm leading-5 text-muted-foreground">未包含 Cookie，本机登录保持不变。</Text>
        }>
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-sm font-medium leading-5 text-foreground">同时导入 Cookie</Text>
            <Switch
              testID="qr-profile-import-cookies"
              checked={includeCookies()}
              disabled={phase() === "importing"}
              accessibilityLabel="同时导入 Web Cookie"
              {...settingsSwitchStyle}
              onChange={({ checked }) => includeCookies.set(checked)}
            />
          </View>
          <Text class="text-sm leading-5 text-muted-foreground">
            {`开启后会替换本机${cookieSites().map(siteLabel).join("、")}的网页登录。请确认配置来自自己的设备。`}
          </Text>
        </If>
      </If>
      <If when={phase() === "error"}>
        <Text testID="qr-profile-dialog-error" role="alert" class="text-sm leading-5 text-destructive">{error()}</Text>
      </If>
    </View>
  );

  return (
    <Dialog
      open
      testID="qr-profile-dialog"
      role="dialog"
      accessibilityLabel={confirming() ? "确认导入配置" : title}
      class={`m-auto w-[416px] max-w-full flex-col overflow-hidden rounded-[16.8px] ${isMobile ? "h-[360px] max-h-[90%] max-w-[92%]" : ""}`}
      closeOnBackdropPress={false}
      closeOnEscape={phase() !== "importing"}
      onOpenChange={({ open }) => { if (!open) close(); }}
    >
      <If when={isMobile} else={body}>
        <Scroll class="min-h-0 flex-1">{body}</Scroll>
      </If>
      <View class="flex-row flex-wrap justify-end gap-2 border-t border-border bg-muted/50 p-4">
        <Button label={confirming() ? "取消" : "关闭"} size="sm" disabled={phase() === "importing"} testID="qr-profile-close" onPress={close} />
        <If when={!manual && editable()}>
          <Button
            label={isMobile ? "重新扫码" : phase() === "error" ? "重新生成" : "生成二维码"}
            size="sm"
            variant="primary"
            testID="qr-profile-generate"
            onPress={() => void (isMobile ? receive() : generate())}
          />
        </If>
        <If when={confirming()}>
          <Button
            label={phase() === "importing" ? "正在导入…" : "合并配置"}
            size="sm"
            variant="primary"
            loading={phase() === "importing"}
            testID="qr-profile-confirm"
            onPress={() => void confirmImport()}
          />
        </If>
      </View>
    </Dialog>
  );
}
