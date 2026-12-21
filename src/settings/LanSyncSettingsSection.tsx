import {
  Clipboard,
  computed,
  cleanup,
  effect,
  signal,
  Text,
  View,
} from "nsh";
import type { ClipboardWrite, JSX } from "nsh";
import {
  Profile,
  type ImportedProfileSummary,
  type LanSyncSession,
} from "rlive-native";
import {
  lanSyncCountdown,
  isSecureLanSyncCode,
  validateLanSyncReceiver,
} from "../features/settings/lanSync";
import { Icon, IconButton, Input, Switch } from "../ui";
import { spinMotion } from "../ui/motion";
import { SettingsActionButton } from "./SettingsActionButton";
import { SettingsChoiceButton } from "./SettingsChoiceButton";
import { SettingsLabel, SettingsSectionFrame, settingsSwitchStyle } from "./SettingsSectionFrame";
import { isMobile } from "../shell/device";

const SYNC_HINT =
  "同步关注、分组、历史和通用设置，不包含本机字幕配置或私有 M3U 地址。发送方可选择加密发送 Web Cookie，接收方确认后才更新登录。";

type LanSyncMode = "send" | "receive";

export type ProfileImportFeedback = {
  kind: "success" | "error";
  text: string;
};

type Feedback = ProfileImportFeedback;

export type SecureLanSource = {
  kind: "lan";
  address: string;
  code: string;
  onFeedback: (message: Feedback) => void;
};

type SendLock = {
  owner: symbol;
  phase: "starting" | "stopping";
};

const lanSyncSendLock = signal<SendLock | null>(null);
let activeSendOwner: symbol | null = null;

function sessionStatusLabel(status: string): string {
  switch (status) {
    case "completed":
      return "传输完成";
    case "expired":
      return "会话已过期";
    case "locked":
      return "会话已锁定";
    case "stopped":
      return "会话已停止";
    default:
      return "等待连接";
  }
}

function copiedFeedback(result: ClipboardWrite, label: string): Feedback {
  switch (result) {
    case "failed":
      return { kind: "error", text: `复制${label}失败，请手动选择并复制。` };
    case "requested":
      return { kind: "success", text: `复制${label}请求已发送，请确认剪贴板内容。` };
    default:
      return { kind: "success", text: `已复制${label}。` };
  }
}

function InputShell(props: { children?: JSX.Element }) {
  return (
    <View class={`${isMobile ? "min-h-12" : "h-8"} flex-row items-center rounded-(--radius) border border-input bg-background`}>
      {props.children}
    </View>
  );
}

function SyncFeedback(props: { feedback: Feedback; testID: string }) {
  const isError = () => props.feedback.kind === "error";
  return (
    <Text
      testID={props.testID}
      role={isError() ? "alert" : undefined}
      accessibilityLiveRegion="polite"
      accessibilityLabel={props.feedback.text}
      class={
        isError()
          ? "text-sm leading-[21px] text-destructive"
          : "text-sm leading-[21px] text-primary"
      }
    >
      {props.feedback.text}
    </Text>
  );
}

function SyncModeLabel() {
  return (
    <View class="flex-row items-center gap-2">
      <Text class="text-sm font-medium leading-5 text-foreground">同步方式</Text>
      <IconButton
        icon="info"
        iconSize={14}
        size="iconXs"
        class="size-4 rounded-full hover:bg-transparent"
        label="查看同步方式说明"
        accessibilityHint={SYNC_HINT}
        tooltip={SYNC_HINT}
      />
    </View>
  );
}

function SyncField(props: {
  title: string;
  children?: JSX.Element;
  divider?: boolean;
  class?: string;
}) {
  return (
    <View class={`gap-[7.25px] ${props.divider ? "pb-3" : ""} ${props.class ?? ""}`}>
      <Text class="text-sm font-medium leading-[19.25px] text-foreground">
        {props.title}
      </Text>
      {props.children}
      <If when={props.divider}>
        <View accessible={false} class="absolute inset-x-0 bottom-0 h-px bg-border-subtle" />
      </If>
    </View>
  );
}

function SessionStatusBadge(props: { status: string }) {
  const waiting = () => props.status === "waiting";
  const completed = () => props.status === "completed";
  return (
    <View
      testID="lan-sync-status"
      accessibilityLabel={sessionStatusLabel(props.status)}
      class={`h-5 self-center flex-row items-center gap-1 rounded-full border px-[7px] ${
        completed() ? "border-transparent bg-secondary" : "border-border"
      }`}
    >
      <If when={waiting()}>
        <View class={`size-3 rounded-full border-[1.5px] border-foreground border-t-transparent ${spinMotion}`} />
      </If>
      <If when={completed()}>
        <Icon name="check" size={12} tone="foreground" />
      </If>
      <Text
        class={`text-xs font-medium ${completed() ? "text-secondary-foreground" : "text-foreground"}`}
      >
        {sessionStatusLabel(props.status)}
      </Text>
    </View>
  );
}

function CopyableValue(props: {
  value: string;
  label: string;
  testID: string;
  copyTestID: string;
  code?: boolean;
  onCopy: () => void;
}) {
  return (
    <InputShell>
      <Input
        testID={props.testID}
        value={props.value}
        readonly
        selectTextOnFocus
        autoComplete="off"
        autoCorrect={false}
        accessibilityLabel={props.label}
        class={`${isMobile ? "min-h-12 text-base" : "h-[30px] text-sm"} min-w-0 flex-1 rounded-(--radius) border-0 bg-transparent pl-2.5 pr-1.5 text-foreground focus-visible:ring-2 focus-visible:ring-ring ${
          props.code ? "font-mono tabular-nums" : ""
        }`}
      />
      <IconButton
        icon="copy"
        label={`复制${props.label}`}
        iconSize={16}
        size="iconSm"
        class={isMobile ? "mr-0" : "mr-1"}
        testID={props.copyTestID}
        onPress={props.onCopy}
      />
    </InputShell>
  );
}

export function LanSyncSettingsSection(props: {
  afterImport: (result: ImportedProfileSummary) => Promise<ProfileImportFeedback>;
  onReceiveSecure: (source: SecureLanSource) => void;
  disabled: boolean;
  formatError: (cause: unknown) => string;
}) {
  const mode = signal<LanSyncMode>("send");
  const includeCookies = signal(false);
  const session = signal<LanSyncSession | null>(null);
  const now = signal(Date.now());
  const sendPending = signal(false);
  const stopPending = signal(false);
  const receivePending = signal(false);
  const address = signal("");
  const code = signal("");
  const feedback = signal<Feedback | null>(null);
  const copyFeedback = signal<Feedback | null>(null);
  const componentOwner = Symbol("lan-sync-send-owner");

  let disposed = false;
  let revision = 0;

  const sessionStatus = computed(() => session()?.status);

  cleanup(() => {
    disposed = true;
    revision += 1;
    const lock = lanSyncSendLock();
    if (lock?.owner === componentOwner || activeSendOwner !== componentOwner) return;

    if (session()?.status !== "waiting") {
      activeSendOwner = null;
      return;
    }

    lanSyncSendLock.set({ owner: componentOwner, phase: "stopping" });
    void Profile.stopLanSync()
      .catch(() => {})
      .finally(() => {
        if (activeSendOwner === componentOwner) activeSendOwner = null;
        if (lanSyncSendLock()?.owner === componentOwner) lanSyncSendLock.set(null);
      });
  });

  effect(() => {
    if (sessionStatus() !== "waiting") return;

    let cancelled = false;
    let timer: number | undefined;
    const pollRevision = revision;

    const schedule = () => {
      if (cancelled || disposed) return;
      timer = setTimeout(() => void poll(), 1_000);
    };

    const poll = async () => {
      let next: LanSyncSession | null = null;
      try {
        next = await Profile.lanSyncStatus();
      } catch {
        // 保留当前可见会话，下一轮继续尝试。
      }
      if (cancelled || disposed || pollRevision !== revision) return;

      if (next !== null) {
        session.set(next);
        if (next.status !== "waiting") {
          includeCookies.set(false);
          return;
        }
      }
      now.set(Date.now());
      schedule();
    };

    schedule();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  function clearFeedback() {
    feedback.set(null);
    copyFeedback.set(null);
  }

  async function copyValue(value: string, label: string) {
    copyFeedback.set(null);
    try {
      const result = await Clipboard.writeText(value);
      if (!disposed) copyFeedback.set(copiedFeedback(result, label));
    } catch {
      if (!disposed) {
        copyFeedback.set({
          kind: "error",
          text: `无法访问剪贴板，请手动选择并复制${label}。`,
        });
      }
    }
  }

  async function startSession() {
    if (sendPending() || stopPending() || lanSyncSendLock() !== null) return;

    const startRevision = ++revision;
    lanSyncSendLock.set({ owner: componentOwner, phase: "starting" });
    sendPending.set(true);
    clearFeedback();
    let next: LanSyncSession;
    try {
      next = await Profile.startLanSync(includeCookies());
    } catch (cause) {
      if (activeSendOwner === componentOwner) activeSendOwner = null;
      if (lanSyncSendLock()?.owner === componentOwner) lanSyncSendLock.set(null);
      if (!disposed && startRevision === revision) {
        session.set(null);
        feedback.set({
          kind: "error",
          text: `创建同步会话失败：${props.formatError(cause)}`,
        });
      }
      return;
    } finally {
      if (!disposed && startRevision === revision) sendPending.set(false);
    }

    if (disposed || mode() !== "send" || startRevision !== revision) {
      if (next.status === "waiting") {
        lanSyncSendLock.set({ owner: componentOwner, phase: "stopping" });
        try {
          await Profile.stopLanSync();
        } catch {
          // 旧实例只结束自己的会话；失败也必须释放锁，避免新实例永久禁用。
        }
      }
      if (activeSendOwner === componentOwner) activeSendOwner = null;
      if (lanSyncSendLock()?.owner === componentOwner) lanSyncSendLock.set(null);
      return;
    }

    activeSendOwner = componentOwner;
    now.set(Date.now());
    session.set(next);
    if (lanSyncSendLock()?.owner === componentOwner) lanSyncSendLock.set(null);
  }

  async function stopSession(): Promise<boolean> {
    if (stopPending() || lanSyncSendLock() !== null) return false;

    lanSyncSendLock.set({ owner: componentOwner, phase: "stopping" });
    stopPending.set(true);
    clearFeedback();
    try {
      await Profile.stopLanSync();
      revision += 1;
      if (activeSendOwner === componentOwner) activeSendOwner = null;
      if (!disposed) {
        now.set(Date.now());
        session.set(null);
        includeCookies.set(false);
      }
      return true;
    } catch (cause) {
      if (!disposed) {
        feedback.set({
          kind: "error",
          text: `停止同步会话失败：${props.formatError(cause)}`,
        });
      }
      return false;
    } finally {
      if (!disposed) stopPending.set(false);
      if (lanSyncSendLock()?.owner === componentOwner) lanSyncSendLock.set(null);
    }
  }

  async function changeMode(next: LanSyncMode) {
    if (
      next === mode() ||
      sendPending() ||
      stopPending() ||
      receivePending() ||
      lanSyncSendLock() !== null
    ) {
      return;
    }
    if (sessionStatus() === "waiting" && !(await stopSession())) return;
    if (disposed) return;
    includeCookies.set(false);
    code.set("");
    mode.set(next);
    clearFeedback();
  }

  async function receiveProfile() {
    if (props.disabled || receivePending() || sendPending() || stopPending()) return;

    const endpoint = address().trim();
    const pairingCode = code().trim();
    const validationError = validateLanSyncReceiver(endpoint, pairingCode);
    if (validationError !== null) {
      feedback.set({ kind: "error", text: `${validationError}。` });
      return;
    }

    clearFeedback();
    if (isSecureLanSyncCode(pairingCode)) {
      code.set("");
      props.onReceiveSecure({ kind: "lan", address: endpoint, code: pairingCode, onFeedback: feedback.set });
      return;
    }

    receivePending.set(true);
    try {
      const imported = await Profile.receiveLanSync(endpoint, pairingCode);
      const result = await props.afterImport(imported);
      if (!disposed) feedback.set(result);
    } catch (cause) {
      if (!disposed) {
        feedback.set({
          kind: "error",
          text: `同步失败：${props.formatError(cause)}`,
        });
      }
    } finally {
      if (!disposed) receivePending.set(false);
    }
  }

  return (
    <SettingsSectionFrame title="局域网同步" testID="lan-sync-settings">
      <View class="gap-3 px-4 py-3">
        <View class="flex-row items-center gap-2">
          <SyncModeLabel />
        </View>

        <View class="flex-row flex-wrap gap-1">
          <SettingsChoiceButton
            label="发送配置"
            selected={mode() === "send"}
            grow
            disabled={
              sendPending() ||
              stopPending() ||
              receivePending() ||
              lanSyncSendLock() !== null
            }
            accessibilityLabel="发送配置"
            testID="lan-sync-send"
            onPress={() => void changeMode("send")}
          />
          <SettingsChoiceButton
            label="接收配置"
            selected={mode() === "receive"}
            grow
            disabled={
              sendPending() ||
              stopPending() ||
              receivePending() ||
              lanSyncSendLock() !== null
            }
            accessibilityLabel="接收配置"
            testID="lan-sync-receive"
            onPress={() => void changeMode("receive")}
          />
        </View>

        <If when={mode() === "send"}>
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-sm font-medium leading-5 text-foreground">包含 Web Cookie</Text>
            <Switch
              testID="lan-sync-include-cookies"
              checked={includeCookies()}
              disabled={sessionStatus() === "waiting" || lanSyncSendLock() !== null}
              accessibilityLabel="局域网发送包含 Web Cookie"
              {...settingsSwitchStyle}
              onChange={({ checked }) => includeCookies.set(checked)}
            />
          </View>
          <If when={includeCookies()}>
            <Text class="text-sm leading-5 text-foreground">
              将加密发送网页登录凭据。22 位配对码两分钟内有效，仅用于自己的设备，请勿分享。
            </Text>
          </If>
          <If when={!session()}>
            <View class="flex-row flex-wrap">
              <SettingsActionButton
                label={sendPending() ? "创建中…" : "创建同步会话"}
                icon="upload"
                variant="primary"
                class={isMobile ? "min-w-[126px]" : "w-[126px]"}
                disabled={lanSyncSendLock() !== null}
                loading={sendPending()}
                accessibilityLabel={
                  sendPending() ? "正在创建同步会话" : "创建同步会话"
                }
                testID="lan-sync-create"
                onPress={() => void startSession()}
              />
            </View>
          </If>

          <If when={session()}>
            {(current) => (
              <View testID="lan-sync-session" class="mt-3 flex-col">
                <View class="flex-row items-start gap-2">
                  <View class="min-w-0 flex-1 flex-col">
                    <View class="flex-row items-center gap-2">
                      <SettingsLabel title="会话状态" />
                      <View accessibilityLiveRegion="polite">
                        <SessionStatusBadge status={current().status} />
                      </View>
                    </View>

                    <If when={current().status === "waiting"}>
                      <Text
                        testID="lan-sync-countdown"
                        accessibilityLiveRegion="polite"
                        class="mt-0.5 text-sm leading-[21px] text-muted-foreground"
                      >
                        {`剩余 ${lanSyncCountdown(current().expiresAt, now())}，成功传输一次后自动关闭。`}
                      </Text>
                    </If>
                  </View>

                  <If when={current().status === "waiting"}>
                    <SettingsActionButton
                      label={stopPending() ? "停止中…" : "停止"}
                      icon="x"
                      appearance="compact"
                      disabled={lanSyncSendLock() !== null}
                      loading={stopPending()}
                      accessibilityLabel={
                        stopPending() ? "正在停止同步会话" : "停止同步会话"
                      }
                      testID="lan-sync-stop"
                      onPress={() => void stopSession()}
                    />
                  </If>
                  <If when={current().status !== "waiting"}>
                    <SettingsActionButton
                      label={sendPending() ? "创建中…" : "重新创建"}
                      icon="refresh-cw"
                      appearance="compact"
                      disabled={lanSyncSendLock() !== null}
                      loading={sendPending()}
                      accessibilityLabel={
                        sendPending() ? "正在重新创建同步会话" : "重新创建同步会话"
                      }
                      testID="lan-sync-restart"
                      onPress={() => void startSession()}
                    />
                  </If>
                </View>

                <If when={current().status === "waiting"}>
                  <View accessible={false} class="mt-[10.5px] h-px bg-border-subtle" />
                  <View testID="lan-sync-addresses" class="mt-[24.5px] flex-col pb-3">
                    <SyncField title="同步地址" divider>
                      <View class="flex-col gap-2">
                        {current().addresses.map((item, index) => (
                          <CopyableValue
                            value={item}
                            label="同步地址"
                            testID={`lan-sync-address:${index}`}
                            copyTestID={`lan-sync-copy-address:${index}`}
                            onCopy={() => void copyValue(item, "同步地址")}
                          />
                        ))}
                      </View>
                    </SyncField>

                    <SyncField title={includeCookies() ? "加密配对码（区分大小写）" : "配对码"} class="mt-6">
                      <CopyableValue
                        value={current().code}
                        label="配对码"
                        code
                        testID="lan-sync-code"
                        copyTestID="lan-sync-copy-code"
                        onCopy={() => void copyValue(current().code, "配对码")}
                      />
                    </SyncField>
                  </View>
                </If>
              </View>
            )}
          </If>
        </If>

        <If when={mode() === "receive"}>
          <View class="mt-3 flex-col">
            <SyncField title="同步地址" divider>
              <InputShell>
                <Input
                  testID="lan-sync-receive-address"
                  value={address()}
                  onChange={({ value }) => {
                    address.set(value);
                    clearFeedback();
                  }}
                  onSubmit={() => void receiveProfile()}
                  placeholder="192.168.1.20:43210"
                  keyboardType="url"
                  autoCapitalize="none"
                  autoComplete="off"
                  autoCorrect={false}
                  readonly={receivePending()}
                  maxLength={512}
                  accessibilityLabel="同步地址"
                  class={`${isMobile ? "min-h-12 text-base" : "h-[30px] text-sm"} min-w-0 flex-1 rounded-(--radius) border-0 bg-transparent px-2.5 text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring`}
                />
              </InputShell>
            </SyncField>

            <SyncField title="配对码" class="mt-6" divider>
              <InputShell>
                <Input
                  testID="lan-sync-receive-code"
                  value={code()}
                  onChange={({ value }) => {
                    code.set(value);
                    clearFeedback();
                  }}
                  onSubmit={() => void receiveProfile()}
                  placeholder="6 位数字或 22 位加密配对码"
                  autoCapitalize="none"
                  autoComplete="off"
                  autoCorrect={false}
                  readonly={receivePending()}
                  maxLength={64}
                  masked={code().length > 6}
                  accessibilityLabel="局域网配对码"
                  class={`${isMobile ? "min-h-12 text-base" : "h-[30px] text-sm"} min-w-0 flex-1 rounded-(--radius) border-0 bg-transparent px-2.5 font-mono text-foreground tabular-nums placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring`}
                />
              </InputShell>
            </SyncField>

            <Text class="mt-2 text-sm leading-5 text-muted-foreground">
              需要导入 Cookie 时，请在发送端开启「包含 Web Cookie」，使用 22 位加密配对码接收后确认。
            </Text>
            <View class="mt-3 flex-row flex-wrap">
              <SettingsActionButton
                label={receivePending() ? "接收中…" : isSecureLanSyncCode(code()) ? "接收并预览" : "接收并合并"}
                icon="download"
                variant="primary"
                class={isMobile ? "min-w-[112px]" : "w-[112px]"}
                disabled={props.disabled || lanSyncSendLock() !== null}
                loading={receivePending()}
                accessibilityLabel={
                  receivePending() ? "正在接收局域网配置" : isSecureLanSyncCode(code()) ? "接收并预览加密配置" : "接收并合并局域网配置"
                }
                testID="lan-sync-receive-submit"
                onPress={() => void receiveProfile()}
              />
            </View>
          </View>
        </If>

        <If when={feedback()}>
          {(current) => (
            <SyncFeedback
              feedback={current()}
              testID={
                current().kind === "success"
                  ? "lan-sync-feedback"
                  : "lan-sync-error"
              }
            />
          )}
        </If>

        <If when={copyFeedback()}>
          {(current) => (
            <SyncFeedback
              feedback={current()}
              testID="lan-sync-copy-feedback"
            />
          )}
        </If>
      </View>
    </SettingsSectionFrame>
  );
}
