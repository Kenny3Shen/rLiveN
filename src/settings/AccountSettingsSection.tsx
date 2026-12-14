import { cleanup, effect, resource, signal, Text } from "nsh";
import { Accounts, BilibiliTv, DouyuCheckin, type BilibiliTvProfile, type WebAccountProfile } from "rlive-native";
import { SITE_LABELS } from "../shared/siteId";
import { AccountDialog, type AccountEditor } from "./AccountDialog";
import { AccountSettingsAction, AccountSettingsRow, type AccountRowStatus } from "./AccountSettingsRow";
import { SettingsSectionFrame } from "./SettingsSectionFrame";

const accountSites = ["bilibili", "douyu", "huya", "douyin"] as const;
const DOUYU_CHECKIN_POLL_INTERVAL_MS = 5_000;

export type AccountSite = (typeof accountSites)[number];

function profileStatus(profile?: WebAccountProfile): AccountRowStatus {
  switch (profile?.status) {
    case "valid":
      return { label: "已登录", tone: "secondary" };
    case "expired":
      return { label: "登录已失效", tone: "danger" };
    case "unknown":
      return { label: "已保存，暂无法验证", tone: "outline" };
    default:
      return { label: "未登录", tone: "outline" };
  }
}

function shortDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  return `${Number(match[2])} 月 ${Number(match[3])} 日`;
}

function appDetails(profile?: BilibiliTvProfile): string | null {
  if (!profile?.hasToken) return null;
  const details = profile.mid ? [`App UID ${profile.mid}`] : [];
  if (profile.expiresAt && profile.status === "valid") {
    const date = new Date(profile.expiresAt * 1000);
    details.push(`${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日到期`);
  }
  return details.join("，") || null;
}

function apiStatus(api: string, state: string, loading: boolean, failed: boolean): AccountRowStatus {
  if (loading) return { label: `${api} 检查中`, tone: "outline" };
  if (failed) return { label: `${api} 读取失败`, tone: "outline" };
  if (state === "valid") return { label: `${api} 已登录`, tone: "secondary" };
  if (state === "expired") return { label: `${api} 已失效`, tone: "danger" };
  if (state === "unknown") return { label: `${api} 待验证`, tone: "outline" };
  return { label: `${api} 未登录`, tone: "outline" };
}

function createDouyuCheckinControls(source: () => number | false) {
  const status = resource(source, async (revision) => ({
    revision,
    summary: await DouyuCheckin.status(),
  }));
  const currentState = () => {
    const loaded = status();
    return loaded?.revision === source() ? loaded.summary : undefined;
  };
  const pending = signal(false);
  const failedRevision = signal<number | null>(null);
  const visible = () => source() !== false;
  let disposed = false;

  cleanup(() => {
    disposed = true;
  });

  effect(() => {
    if (!visible()) return;
    const timer = setInterval(() => {
      if (!disposed && !pending() && !status.loading()) status.refetch();
    }, DOUYU_CHECKIN_POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  });

  function resultText(): string | null {
    if (!visible()) return null;
    const current = currentState();
    if (current === undefined) {
      return status.state() === "errored" ? null : "正在读取签到状态。";
    }
    if (current.lastStatus === "success" || current.lastStatus === "already") {
      return "今日已签到。";
    }
    if (current.enabled && current.lastStatus === "failed") {
      return current.lastMessage ?? "今日签到未成功。";
    }
    if (current.enabled) {
      return current.lastSuccessDate
        ? `上次签到：${shortDate(current.lastSuccessDate)}。`
        : "今日尚未签到。";
    }
    return null;
  }

  function errorText(): string | null {
    if (!visible()) return null;
    if (failedRevision() === source()) return "自动签到设置保存失败，请重试。";
    if (status.state() === "errored") return "签到状态读取失败，请重试。";
    if (currentState()?.hasCookie === false) {
      return "斗鱼登录凭据不完整，请重新登录斗鱼后再开启自动签到。";
    }
    return null;
  }

  async function setEnabled(enabled: boolean) {
    const current = currentState();
    const revision = source();
    if (
      revision === false ||
      pending() ||
      current === undefined ||
      current.hasCookie === false ||
      current.enabled === enabled
    ) {
      return;
    }
    pending.set(true);
    failedRevision.set(null);
    try {
      const summary = await DouyuCheckin.setEnabled(enabled);
      if (!disposed && source() === revision) status.mutate({ revision, summary });
    } catch {
      if (!disposed && source() === revision) failedRevision.set(revision);
    } finally {
      if (!disposed) pending.set(false);
    }
  }

  return {
    state: currentState,
    enabled: () => currentState()?.enabled ?? false,
    pending,
    resultText,
    errorText,
    setEnabled: (enabled: boolean) => void setEnabled(enabled),
  };
}

function AccountSiteRow(props: {
  site: AccountSite;
  last: boolean;
  onOpen: (editor: AccountEditor) => void;
  onBilibiliChange?: (appChanged: boolean) => void;
}) {
  const bilibili = props.site === "bilibili";
  const appProfile = resource(() => bilibili ? "bilibili" : false, () => BilibiliTv.getProfile());
  const profile = resource(
    () => props.site,
    (site) => Accounts.getProfile(site),
  );
  const lastChange = signal<string | null>(null);
  const accountRevision = signal(0);
  const douyuCheckin = createDouyuCheckinControls(() =>
    props.site === "douyu" && profile()?.hasCookie && !profile.loading()
      ? accountRevision()
      : false,
  );
  const name = () => SITE_LABELS[props.site]!;
  const status = (): AccountRowStatus => bilibili
    ? apiStatus("Web", profile()?.status ?? "none", profile.loading(), profile.state() === "errored")
    : profile.loading()
      ? { label: lastChange() ?? "正在检查登录状态", tone: "outline" }
      : profile.state() === "errored"
        ? { label: "无法读取本机账号", tone: "outline" }
        : profileStatus(profile());

  function open(mode: AccountEditor["mode"]) {
    props.onOpen({
      site: props.site,
      mode,
      onSaved: (message) => {
        lastChange.set(message);
        if (bilibili) {
          if (mode !== "manual") appProfile.refetch();
          props.onBilibiliChange?.(mode !== "manual");
        }
        profile.refetch();
        accountRevision.update((revision) => revision + 1);
      },
    });
  }

  return (
    <AccountSettingsRow
      id={`account-${props.site}`}
      siteId={props.site}
      title={name()}
      status={status()}
      appStatus={bilibili ? apiStatus("App", appProfile()?.status ?? "none", appProfile.loading(), appProfile.state() === "errored") : undefined}
      metadata={profile()?.status !== "expired" ? profile()?.username : null}
      level={profile()?.status === "valid" ? profile()?.level : null}
      last={props.last}
      control={
        <>
          <If when={props.site !== "douyin"}>
            <AccountSettingsAction
              label="扫码登录"
              accessibilityLabel={`${name()}扫码登录`}
              testID={`account-${props.site}-scan`}
              onPress={() => open("qr")}
            />
          </If>
          <AccountSettingsAction
            label={bilibili ? "手动输入 Web" : "手动输入"}
            accessibilityLabel={`${name()}手动输入 Cookie`}
            testID={`account-${props.site}-manual`}
            onPress={() => open("manual")}
          />
          <If when={!profile.loading() && (profile.state() === "errored" || profile()?.status === "unknown" ||
            (bilibili && (appProfile.state() === "errored" || appProfile()?.status === "unknown")))}>
            <AccountSettingsAction
              label="重试检查"
              accessibilityLabel={`重试检查${name()}账号`}
              testID={`account-${props.site}-retry`}
              onPress={() => {
                lastChange.set(null);
                profile.refetch();
                if (bilibili) appProfile.refetch();
              }}
            />
          </If>
          <If when={profile()?.hasCookie || appProfile()?.hasToken}>
            <AccountSettingsAction
              label="退出登录"
              variant="danger"
              accessibilityLabel={`${name()}退出登录`}
              testID={`account-${props.site}-clear`}
              onPress={() => open("clear")}
            />
          </If>
          <If when={props.site === "douyu" && profile()?.hasCookie}>
            <AccountSettingsAction
              label="自动签到"
              variant={douyuCheckin.enabled() ? "primary" : "secondary"}
              selected={douyuCheckin.enabled()}
              loading={douyuCheckin.pending()}
              disabled={
                douyuCheckin.pending() ||
                douyuCheckin.state() === undefined ||
                douyuCheckin.state()?.hasCookie === false
              }
              accessibilityLabel={`${douyuCheckin.enabled() ? "关闭" : "开启"}斗鱼自动签到`}
              testID="account-douyu-checkin"
              onPress={() => douyuCheckin.setEnabled(!douyuCheckin.enabled())}
            />
          </If>
        </>
      }
    >
      <If when={bilibili && appDetails(appProfile())}>
        {(details) => <Text class="text-sm leading-5 text-muted-foreground">{details()}</Text>}
      </If>
      <If when={bilibili && lastChange()}>
        {(message) => (
          <Text accessibilityLiveRegion="polite" class="text-sm leading-5 text-muted-foreground">{message()}</Text>
        )}
      </If>
      <If when={douyuCheckin.resultText()}>
        {(text) => (
          <Text
            testID="account-douyu-checkin-status"
            accessibilityLiveRegion="polite"
            class="text-sm leading-5 text-muted-foreground"
          >
            {text()}
          </Text>
        )}
      </If>
      <If when={douyuCheckin.errorText()}>
        {(message) => (
          <Text
            testID="account-douyu-checkin-error"
            role="alert"
            accessibilityLiveRegion="polite"
            class="text-sm leading-5 text-destructive"
          >
            {message()}
          </Text>
        )}
      </If>
    </AccountSettingsRow>
  );
}

export function AccountSettingsSection(props: {
  onDialogOpenChange: (open: boolean) => void;
  onBilibiliChange?: (appChanged: boolean) => void;
}) {
  const editor = signal<AccountEditor | null>(null);

  function setEditor(next: AccountEditor | null) {
    editor.set(next);
    props.onDialogOpenChange(next !== null);
  }

  cleanup(() => props.onDialogOpenChange(false));

  return (
    <>
      <SettingsSectionFrame
        title="平台账号"
        hint="登录信息仅保存在本机，用于推荐、观看和弹幕发送。"
        testID="account-settings"
      >
        <Each of={accountSites} key={(site) => site}>
          {(site, index) => (
            <AccountSiteRow
              site={site()}
              last={index() === accountSites.length - 1}
              onOpen={setEditor}
              onBilibiliChange={props.onBilibiliChange}
            />
          )}
        </Each>
      </SettingsSectionFrame>
      <If when={editor()}>
        {(current) => <AccountDialog editor={current()} onClose={() => setEditor(null)} />}
      </If>
    </>
  );
}
