import { platform, resource, signal, Text, View } from "nsh";
import { Settings } from "rlive-native";
import { isHttpUrl } from "../features/iptv/playlistSource";
import { directPlaybackSupport } from "../iptv/playback";
import { Button, Icon, Input, useFeedback } from "../ui";
import { fieldSurfaceClass } from "../ui/styles";
import { githubProxyOptions, normalizeGithubProxy, type GithubProxy } from "./githubProxy";
import { PreferenceSelect } from "./PreferenceSelect";
import { SettingsChoiceButton } from "./SettingsChoiceButton";
import {
  normalizeProxyMode,
  proxyModeDescription,
  type ProxyMode,
  type ProxySettings,
  type ProxySettingsApi,
} from "./proxySettings";
import { SettingsLabel, SettingsRow, SettingsSectionFrame } from "./SettingsSectionFrame";
import { isMobile } from "../shell/device";

const proxyModes = [
  { value: "auto", label: "自动" },
  { value: "off", label: "关闭" },
  { value: "custom", label: "自定义" },
] as const;

function normalizeM3uUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed || null;
}

function SettingsUrlField(props: {
  inputTestID: string;
  label: string;
  hint?: string;
  placeholder: string;
  value: string;
  actionLabel: string;
  actionTestID: string;
  actionAccessibilityLabel: string;
  disabled?: boolean;
  saving?: boolean;
  withPlayIcon?: boolean;
  onChange: (value: string) => void;
  onSubmit: () => void;
}) {
  return (
    <View class="gap-[7.25px]">
      <SettingsLabel title={props.label} hint={props.hint} />
      <View class={`${fieldSurfaceClass} flex-row items-center rounded-(--radius) ${isMobile ? "h-10" : "h-8"}`}>
        <Input
          testID={props.inputTestID}
          value={props.value}
          onChange={({ value }) => props.onChange(value)}
          onSubmit={props.onSubmit}
          placeholder={props.placeholder}
          keyboardType="url"
          autoCapitalize="none"
          autoComplete="off"
          autoCorrect={false}
          readonly={props.saving}
          maxLength={2048}
          accessibilityLabel={props.label}
          class={`min-w-0 flex-1 rounded-(--radius) border-0 bg-transparent pl-2.5 pr-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring ${isMobile ? "h-9" : "min-h-0 h-[30px]"}`}
        />
        <Button
          variant="secondary"
          size="compact"
          class={`mr-0.5 gap-1.5 rounded-(--radius) border-0 bg-secondary px-2.5 ${isMobile ? "h-8 shrink-0" : "h-[30px]"} ${props.withPlayIcon ? (isMobile ? "min-w-[68px]" : "w-[72px]") : ""}`}
          loading={props.saving}
          disabled={props.disabled}
          accessibilityLabel={props.actionAccessibilityLabel}
          testID={props.actionTestID}
          onPress={props.onSubmit}
        >
          {props.withPlayIcon ? <Icon name="play" size={14} tone="foreground" /> : null}
          <Text class="text-sm font-medium text-foreground">{props.actionLabel}</Text>
        </Button>
      </View>
    </View>
  );
}

const githubProxyItems = githubProxyOptions.map(({ value, label }) => ({ value, title: label }));

function GithubProxyRow() {
  const loaded = resource(async () => normalizeGithubProxy(await Settings.getGithubProxy()));
  const saving = signal(false);
  const notify = useFeedback("github-proxy-save");

  async function save(next: GithubProxy) {
    const previous = loaded();
    if (!previous || previous === next || saving()) return;
    saving.set(true);
    loaded.mutate(next);
    notify(null);
    try {
      await Settings.setGithubProxy(next);
    } catch {
      loaded.mutate(previous);
      notify({
        kind: "error",
        text: "加速代理保存失败，请重试。",
        retryLabel: "重试保存加速代理",
        retry: () => void save(next),
      });
    } finally {
      saving.set(false);
    }
  }

  return (
    <SettingsRow
      title="加速代理"
      hint="获取应用更新或语音资源时，如果无法连接 GitHub，会先尝试所选代理，再尝试另一个代理。选择「关闭」则不使用加速代理。"
      last
      wrap
      control={
        <>
          <If when={loaded.loading() || loaded.state() === "unresolved"}>
            <Text class="text-sm text-muted-foreground">正在读取</Text>
          </If>
          <If when={loaded.state() === "errored"}>
            <Button label="读取失败，重试" size="sm" accessibilityLabel="重试读取加速代理" onPress={() => void loaded.refetch()} />
          </If>
          <If when={loaded()}>
            {(current) => (
              <PreferenceSelect
                label="加速代理"
                testID="github-proxy"
                items={githubProxyItems}
                value={current()}
                disabled={saving()}
                onChange={(value) => void save(normalizeGithubProxy(value))}
              />
            )}
          </If>
        </>
      }
    />
  );
}

function ProxySettingsSection(props: {
  loadProxySettings: ProxySettingsApi["load"];
  saveProxySettings: ProxySettingsApi["save"];
}) {
  const loaded = resource(async (): Promise<ProxySettings> => {
    const current = await props.loadProxySettings();
    return {
      mode: normalizeProxyMode(current.mode),
      address: current.address?.trim() ? current.address : null,
    };
  });
  const modeDraft = signal<ProxyMode | undefined>(undefined);
  const addressDraft = signal<string | undefined>(undefined);
  const notify = useFeedback("proxy-save");
  const saving = signal(false);

  const loading = () => loaded.state() === "unresolved" || loaded.loading();
  const loadError = () => loaded.state() === "errored";
  const mode = () => modeDraft() ?? loaded()?.mode ?? "auto";
  const address = () => addressDraft() ?? loaded()?.address ?? "";
  const edited = () => modeDraft() !== undefined || addressDraft() !== undefined;

  function selectMode(next: ProxyMode) {
    if (saving() || mode() === next) return;
    modeDraft.set(next);
    notify(null);
  }

  function changeAddress(value: string) {
    addressDraft.set(value);
    notify(null);
  }

  async function save() {
    if (saving() || loading() || loadError() || !edited()) return;

    const nextMode = mode();
    const nextAddress = nextMode === "custom" ? address().trim() || null : null;
    const retainedAddress = nextMode === "custom" ? nextAddress : (loaded()?.address ?? null);
    saving.set(true);
    notify(null);
    try {
      await props.saveProxySettings(nextMode, nextAddress);
      loaded.mutate({ mode: nextMode, address: retainedAddress });
      modeDraft.set(undefined);
      addressDraft.set(undefined);
      notify({ kind: "success", text: "代理设置已保存" });
    } catch {
      notify({ kind: "error", text: "代理设置保存失败，请重试。" });
    } finally {
      saving.set(false);
    }
  }

  return (
    <SettingsSectionFrame title="代理" testID="proxy-settings">
      <If when={loading()}>
        <SettingsRow testID="settings-loading" title="正在读取代理设置" />
      </If>

      <If when={loadError()}>
        <View testID="settings-load-error" class="gap-3 border-b border-border-subtle px-4 py-3">
          <View class="gap-0.5">
            <Text class="text-sm font-medium leading-5 text-foreground">代理设置读取失败</Text>
            <Text class="text-sm leading-[21px] text-muted-foreground">
              请确认本机设置可读后重试。
            </Text>
          </View>
          <Button
            label="重试"
            size="sm"
            accessibilityLabel="重试读取代理设置"
            testID="settings-retry"
            onPress={() => void loaded.refetch()}
          />
        </View>
      </If>

      <If when={!loading() && !loadError()}>
        <SettingsRow
          title="代理模式"
          hint={`${proxyModeDescription(mode(), address().trim().length > 0)}。保存后用于后续请求，已连接的播放需重新打开；切换模式不清除地址。`}
          status={edited() ? "有未保存的更改" : undefined}
          wrap={isMobile && (edited() || saving())}
          control={
            <View class="flex-row flex-wrap items-center justify-end gap-1">
              {proxyModes.map(({ value, label }) => (
                <SettingsChoiceButton
                  label={label}
                  selected={mode() === value}
                  disabled={saving()}
                  accessibilityLabel={`${label}代理模式`}
                  testID={`proxy-mode-${value}`}
                  onPress={() => selectMode(value)}
                />
              ))}
              <If when={edited() || saving()}>
                <Button
                  label={saving() ? "保存中" : "保存"}
                  variant="ghost"
                  size="compact"
                  loading={saving()}
                  accessibilityLabel={saving() ? "正在保存代理设置" : "保存代理设置"}
                  testID="proxy-save"
                  onPress={() => void save()}
                />
              </If>
            </View>
          }
        />

        <If when={mode() === "custom"}>
          <View testID="proxy-address-row" class="gap-2 border-b border-border-subtle px-4 py-3">
            <SettingsLabel title="代理地址" hint="支持 HTTP 或 HTTPS，可省略 http:// 前缀。" />
            <Input
              testID="proxy-address"
              value={address()}
              onChange={({ value }) => changeAddress(value)}
              onSubmit={() => void save()}
              placeholder="127.0.0.1:7890"
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              readonly={saving()}
              maxLength={2048}
              accessibilityLabel="代理地址"
              class={`w-full px-2.5 text-sm ${isMobile ? "h-10" : "h-8"}`}
            />
          </View>
        </If>
      </If>
      <GithubProxyRow />
    </SettingsSectionFrame>
  );
}

function IptvSourceSettingsSection(props: {
  onCustomM3uUrlChange?: (url: string | null) => void;
}) {
  const loaded = resource(async () => normalizeM3uUrl(await Settings.getIptvCustomM3uUrl()));
  const draft = signal<string | undefined>(undefined);
  const notify = useFeedback("iptv-m3u-save");
  const saving = signal(false);

  const loading = () => loaded.state() === "unresolved" || loaded.loading();
  const loadError = () => loaded.state() === "errored";
  const address = () => draft() ?? loaded() ?? "";

  async function save() {
    if (saving() || loading() || loadError()) return;
    const next = normalizeM3uUrl(address());
    if (next !== null && !isHttpUrl(next)) {
      notify({ kind: "error", text: "请输入以 http:// 或 https:// 开头的 M3U 地址" });
      return;
    }
    saving.set(true);
    notify(null);
    try {
      await Settings.setIptvCustomM3uUrl(next);
      const readBack = normalizeM3uUrl(await Settings.getIptvCustomM3uUrl());
      if (readBack !== next) throw new Error("m3u readback mismatch");
      loaded.mutate(readBack);
      props.onCustomM3uUrlChange?.(readBack);
      draft.set(undefined);
      notify({ kind: "success", text: next === null ? "自定义 M3U 地址已清除" : "自定义 M3U 地址已保存" });
    } catch {
      notify({ kind: "error", text: "M3U 地址保存失败，请重试。" });
    } finally {
      saving.set(false);
    }
  }

  return (
    <SettingsSectionFrame title="IPTV 源" testID="iptv-m3u-settings">
      <If when={loading()}>
        <SettingsRow testID="iptv-m3u-loading" title="正在读取 IPTV 源设置" last />
      </If>

      <If when={loadError()}>
        <View testID="iptv-m3u-load-error" class="gap-3 px-4 py-3">
          <View class="gap-0.5">
            <Text class="text-sm font-medium leading-5 text-foreground">IPTV 源设置读取失败</Text>
            <Text class="text-sm leading-[21px] text-muted-foreground">
              请确认本机设置可读后重试。
            </Text>
          </View>
          <Button
            label="重试"
            size="sm"
            accessibilityLabel="重试读取 IPTV 源设置"
            testID="iptv-m3u-load-retry"
            onPress={() => void loaded.refetch()}
          />
        </View>
      </If>

      <If when={!loading() && !loadError()}>
        <View class="gap-2 px-4 py-3">
          <SettingsUrlField
            inputTestID="iptv-m3u-url"
            label="M3U 地址"
            placeholder="https://example.com/playlist.m3u"
            value={address()}
            actionLabel={saving() ? "正在保存" : "保存"}
            actionAccessibilityLabel="保存 M3U 地址"
            actionTestID="iptv-m3u-save"
            saving={saving()}
            onChange={(value) => {
              draft.set(value);
              notify(null);
            }}
            onSubmit={() => void save()}
          />
        </View>
      </If>
    </SettingsSectionFrame>
  );
}

function DirectPlaybackSettingsSection(props: { onPlayDirect?: (url: string) => void }) {
  const draft = signal("");
  const notify = useFeedback("direct-play");

  function play() {
    const next = draft().trim();
    const support = directPlaybackSupport(next);
    if (!support.playable) {
      notify({ kind: "error", text: support.reason });
      return;
    }
    if (!props.onPlayDirect) {
      notify({ kind: "error", text: "直链播放入口尚未接入。" });
      return;
    }
    notify(null);
    try {
      props.onPlayDirect(next);
    } catch {
      notify({ kind: "error", text: "无法开始播放，请重试。" });
    }
  }

  return (
    <SettingsSectionFrame title="直链播放" testID="direct-play-settings">
      <View class="gap-2 px-4 py-3">
        <SettingsUrlField
          inputTestID="direct-play-url"
          label="媒体直链"
          hint={platform.os === "windows"
            ? "支持 HTTP 或 HTTPS 的 HLS、FLV、MPEG-TS、MP4、M4V、WebM、MOV 和 MKV。播放链接不会写入观看记录。"
            : "支持 HTTP 或 HTTPS 的 HLS、MP4，播放链接不会写入观看记录。"}
          placeholder="https://example.com/live.m3u8"
          value={draft()}
          actionLabel="播放"
          actionAccessibilityLabel="播放媒体直链"
          actionTestID="direct-play-submit"
          disabled={!props.onPlayDirect}
          withPlayIcon
          onChange={(value) => {
            draft.set(value);
            notify(null);
          }}
          onSubmit={play}
        />
        <If when={props.onPlayDirect === undefined}>
          <Text testID="direct-play-unavailable" class="text-sm text-muted-foreground">
            直链播放入口尚未接入。
          </Text>
        </If>
      </View>
    </SettingsSectionFrame>
  );
}

export function NetworkSettingsSection(props: {
  loadProxySettings: ProxySettingsApi["load"];
  saveProxySettings: ProxySettingsApi["save"];
  onPlayDirect?: (url: string) => void;
  onIptvCustomM3uUrlChange?: (url: string | null) => void;
}) {
  return (
    <View class="w-full flex-col gap-4">
      <ProxySettingsSection
        loadProxySettings={props.loadProxySettings}
        saveProxySettings={props.saveProxySettings}
      />
      <IptvSourceSettingsSection onCustomM3uUrlChange={props.onIptvCustomM3uUrlChange} />
      <DirectPlaybackSettingsSection onPlayDirect={props.onPlayDirect} />
    </View>
  );
}
