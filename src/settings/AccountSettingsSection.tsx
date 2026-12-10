import { cleanup, effect, resource, signal, Text, View } from "nsh";
import { Accounts, DouyuCheckin, type WebAccountProfile } from "rlive-native";
import { SITE_LABELS } from "../shared/siteId";
import { Button } from "../ui";
import { SiteLogo } from "../ui/SiteLogo";
import { AccountDialog, type AccountEditor } from "./AccountDialog";
import { BilibiliTvAccountRow } from "./BilibiliTvAccountRow";
import { SettingsRow, SettingsSectionFrame } from "./SettingsSectionFrame";

const accountSites = ["bilibili", "douyu", "huya", "douyin"] as const;
const DOUYU_CHECKIN_POLL_INTERVAL_MS = 5_000;

export type AccountSite = (typeof accountSites)[number];

function profileStatus(profile?: WebAccountProfile): string {
  switch (profile?.status) {
    case "valid":
      return "已登录";
    case "expired":
      return "登录已失效";
    case "unknown":
      return "已保存，暂无法验证";
    default:
      return "未登录";
  }
}

function shortDate(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return value;
  return `${Number(match[2])} 月 ${Number(match[3])} 日`;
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
}) {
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
  const status = () =>
    profile.loading()
      ? (lastChange() ?? "正在检查登录状态")
      : profile.state() === "errored"
        ? "无法读取本机账号"
        : profileStatus(profile());

  function open(mode: AccountEditor["mode"]) {
    props.onOpen({
      site: props.site,
      mode,
      onSaved: (message) => {
        lastChange.set(message);
        profile.refetch();
        accountRevision.update((revision) => revision + 1);
      },
    });
  }

  return (
    <SettingsRow
      testID={`account-${props.site}-row`}
      last={props.last}
      compact
      title={
        <View class="min-w-0 flex-row items-center gap-3">
          <SiteLogo siteId={props.site} />
          <View class="min-w-0 flex-1 gap-0.5">
            <View class="min-w-0 flex-row items-center gap-2">
              <Text class="shrink-0 text-sm font-medium leading-5 text-foreground">{name()}</Text>
              <If when={profile()?.username && profile()?.status !== "expired"}>
                <Text class="min-w-0 shrink truncate text-sm leading-5 text-muted-foreground">
                  {profile()?.username}
                </Text>
              </If>
              <If when={profile()?.level != null && profile()?.status === "valid"}>
                <Text class="shrink-0 text-sm leading-5 text-muted-foreground">
                  等级 {profile()?.level}
                </Text>
              </If>
            </View>
            <Text
              testID={`account-${props.site}-status`}
              accessibilityLiveRegion="polite"
              class={`truncate text-sm leading-5 ${profile()?.status === "expired" ? "text-destructive" : "text-muted-foreground"}`}
            >
              {status()}
            </Text>
            <If when={props.site === "douyu" && profile()?.hasCookie}>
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
            </If>
          </View>
        </View>
      }
      control={
        <View class="flex-row items-center gap-2">
          <If
            when={
              !profile.loading() &&
              (profile.state() === "errored" || profile()?.status === "unknown")
            }
          >
            <Button
              label="重试检查"
              size="compact"
              variant="ghost"
              accessibilityLabel={`重新检查${name()}账号`}
              testID={`account-${props.site}-retry`}
              onPress={() => {
                lastChange.set(null);
                profile.refetch();
              }}
            />
          </If>
          <If when={props.site !== "douyin"}>
            <Button
              label="扫码登录"
              size="compact"
              accessibilityLabel={`${name()}扫码登录`}
              testID={`account-${props.site}-scan`}
              onPress={() => open("qr")}
            />
          </If>
          <Button
            label="填写 Cookie"
            size="compact"
            accessibilityLabel={`${name()}填写 Cookie`}
            testID={`account-${props.site}-manual`}
            onPress={() => open("manual")}
          />
          <If when={profile()?.hasCookie}>
            <Button
              label="移除"
              size="compact"
              variant="ghost"
              accessibilityLabel={`移除${name()}本机账号`}
              testID={`account-${props.site}-clear`}
              onPress={() => open("clear")}
            />
          </If>
          <If when={props.site === "douyu" && profile()?.hasCookie}>
            <Button
              label="自动签到"
              size="compact"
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
        </View>
      }
    />
  );
}

export function AccountSettingsSection(props: {
  onDialogOpenChange: (open: boolean) => void;
  onBilibiliTvAuthorizationChanged?: () => void;
}) {
  const editor = signal<AccountEditor | null>(null);
  const tvDialogOpen = signal(false);

  function reportDialogOpen() {
    props.onDialogOpenChange(editor() !== null || tvDialogOpen());
  }

  function setEditor(next: AccountEditor | null) {
    editor.set(next);
    reportDialogOpen();
  }

  function setTvDialogOpen(open: boolean) {
    tvDialogOpen.set(open);
    reportDialogOpen();
  }

  cleanup(() => props.onDialogOpenChange(false));

  return (
    <>
      <SettingsSectionFrame title="平台账号" testID="account-settings">
        <BilibiliTvAccountRow
          onDialogOpenChange={setTvDialogOpen}
          onAuthorizationChanged={props.onBilibiliTvAuthorizationChanged}
        />
        <Each of={accountSites} key={(site) => site}>
          {(site, index) => (
            <AccountSiteRow
              site={site()}
              last={index() === accountSites.length - 1}
              onOpen={setEditor}
            />
          )}
        </Each>
      </SettingsSectionFrame>
      <Text class="px-4 text-sm leading-5 text-muted-foreground">
        Cookie 仅保存在本机。支持的平台会使用已保存的登录凭据观看直播或发送弹幕。
      </Text>
      <If when={editor()}>
        {(current) => <AccountDialog editor={current()} onClose={() => setEditor(null)} />}
      </If>
    </>
  );
}
