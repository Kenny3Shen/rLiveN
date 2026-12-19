import { resource, signal, Text, View } from "nsh";
import { Settings } from "rlive-native";
import { isHttpUrl } from "../features/iptv/playlistSource";
import { directMediaProtocol } from "../iptv/playback";
import { Button, Icon, Input } from "../ui";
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

type Feedback = {
  kind: "success" | "error";
  text: string;
};

const proxyModes = [
  { value: "auto", label: "自动" },
  { value: "off", label: "关闭" },
  { value: "custom", label: "自定义" },
] as const;

function SettingsSaveFeedback(props: { feedback: Feedback; testID: string }) {
  const isError = () => props.feedback.kind === "error";
  return (
    <Text
      testID={`${props.testID}-${props.feedback.kind}`}
      role={isError() ? "alert" : undefined}
      accessibilityLiveRegion="polite"
      accessibilityLabel={props.feedback.text}
      class={isError() ? "text-sm text-destructive" : "text-sm text-primary"}
    >
      {props.feedback.text}
    </Text>
  );
}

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
      <View class={`flex-row items-center rounded-(--radius) border border-input bg-background ${isMobile ? "min-h-12" : "h-8"}`}>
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
          class={`min-w-0 flex-1 rounded-(--radius) border-0 bg-transparent pl-2.5 pr-1.5 text-foreground placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring ${isMobile ? "min-h-12 text-base" : "min-h-0 h-[30px] text-sm"}`}
        />
        <Button
          variant="secondary"
          size="compact"
          class={`mr-0.5 gap-1.5 rounded-(--radius) border-0 bg-secondary px-2.5 ${isMobile ? "min-h-12 shrink-0" : "h-[30px]"} ${props.withPlayIcon ? (isMobile ? "min-w-[72px]" : "w-[72px]") : ""}`}
          loading={props.saving}
          disabled={props.disabled}
          accessibilityLabel={props.actionAccessibilityLabel}
          testID={props.actionTestID}
          onPress={props.onSubmit}
        >
          {props.withPlayIcon ? <Icon name="play" size={16} tone="foreground" /> : null}
          <Text class={`${isMobile ? "text-base" : "text-sm"} font-medium text-foreground`}>{props.actionLabel}</Text>
        </Button>
      </View>
    </View>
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
  const feedback = signal<Feedback | null>(null);
  const saving = signal(false);

  const loading = () => loaded.state() === "unresolved" || loaded.loading();
  const loadError = () => loaded.state() === "errored";
  const mode = () => modeDraft() ?? loaded()?.mode ?? "auto";
  const address = () => addressDraft() ?? loaded()?.address ?? "";
  const edited = () => modeDraft() !== undefined || addressDraft() !== undefined;

  function selectMode(next: ProxyMode) {
    if (saving() || mode() === next) return;
    modeDraft.set(next);
    feedback.set(null);
  }

  function changeAddress(value: string) {
    addressDraft.set(value);
    feedback.set(null);
  }

  async function save() {
    if (saving() || loading() || loadError() || !edited()) return;

    const nextMode = mode();
    const nextAddress = nextMode === "custom" ? address().trim() || null : null;
    const retainedAddress = nextMode === "custom" ? nextAddress : (loaded()?.address ?? null);
    saving.set(true);
    feedback.set(null);
    try {
      await props.saveProxySettings(nextMode, nextAddress);
      loaded.mutate({ mode: nextMode, address: retainedAddress });
      modeDraft.set(undefined);
      addressDraft.set(undefined);
      feedback.set({ kind: "success", text: "代理设置已保存" });
    } catch {
      feedback.set({ kind: "error", text: "代理设置保存失败，请重试。" });
    } finally {
      saving.set(false);
    }
  }

  return (
    <SettingsSectionFrame title="代理" testID="proxy-settings">
      <If when={loading()}>
        <SettingsRow testID="settings-loading" title="正在读取代理设置" last />
      </If>

      <If when={loadError()}>
        <View testID="settings-load-error" class="gap-3 px-4 py-3">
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
          last={mode() !== "custom"}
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
          <View testID="proxy-address-row" class="gap-2 px-4 py-3">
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
              class={`w-full rounded-(--radius) border border-input bg-background px-2.5 text-foreground focus-visible:ring-2 focus-visible:ring-ring ${isMobile ? "min-h-12 text-base" : "h-8 text-sm"}`}
            />
          </View>
        </If>

        <If when={feedback()}>
          {(current) => (
            <View class="px-4 py-3">
              <SettingsSaveFeedback testID="proxy-save" feedback={current()} />
            </View>
          )}
        </If>
      </If>
    </SettingsSectionFrame>
  );
}

function IptvSourceSettingsSection() {
  const loaded = resource(async () => normalizeM3uUrl(await Settings.getIptvCustomM3uUrl()));
  const draft = signal<string | undefined>(undefined);
  const feedback = signal<Feedback | null>(null);
  const saving = signal(false);

  const loading = () => loaded.state() === "unresolved" || loaded.loading();
  const loadError = () => loaded.state() === "errored";
  const address = () => draft() ?? loaded() ?? "";

  async function save() {
    if (saving() || loading() || loadError()) return;
    const next = normalizeM3uUrl(address());
    if (next !== null && !isHttpUrl(next)) {
      feedback.set({ kind: "error", text: "请输入以 http:// 或 https:// 开头的 M3U 地址" });
      return;
    }
    saving.set(true);
    feedback.set(null);
    try {
      await Settings.setIptvCustomM3uUrl(next);
      const readBack = normalizeM3uUrl(await Settings.getIptvCustomM3uUrl());
      if (readBack !== next) throw new Error("m3u readback mismatch");
      loaded.mutate(readBack);
      draft.set(undefined);
      feedback.set({ kind: "success", text: next === null ? "自定义 M3U 地址已清除" : "自定义 M3U 地址已保存" });
    } catch {
      feedback.set({ kind: "error", text: "M3U 地址保存失败，请重试。" });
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
              feedback.set(null);
            }}
            onSubmit={() => void save()}
          />
          <If when={feedback()}>
            {(current) => (
              <SettingsSaveFeedback testID="iptv-m3u-save" feedback={current()} />
            )}
          </If>
        </View>
      </If>
    </SettingsSectionFrame>
  );
}

function DirectPlaybackSettingsSection(props: { onPlayDirect?: (url: string) => void }) {
  const draft = signal("");
  const error = signal<string | null>(null);

  function play() {
    const next = draft().trim();
    if (!isHttpUrl(next)) {
      error.set("请输入以 http:// 或 https:// 开头的媒体直链");
      return;
    }
    if (directMediaProtocol(next) === null) {
      error.set("仅支持经本机媒体中继播放的 HLS 或 MP4 直链");
      return;
    }
    if (!props.onPlayDirect) {
      error.set("直链播放入口尚未接入。");
      return;
    }
    error.set(null);
    try {
      props.onPlayDirect(next);
    } catch {
      error.set("无法开始播放，请重试。");
    }
  }

  return (
    <SettingsSectionFrame title="直链播放" testID="direct-play-settings">
      <View class="gap-2 px-4 py-3">
        <SettingsUrlField
          inputTestID="direct-play-url"
          label="媒体直链"
          hint="支持 HTTP 或 HTTPS 的 HLS、MP4，播放链接不会写入观看记录。"
          placeholder="https://example.com/live.m3u8"
          value={draft()}
          actionLabel="播放"
          actionAccessibilityLabel="播放媒体直链"
          actionTestID="direct-play-submit"
          disabled={!props.onPlayDirect}
          withPlayIcon
          onChange={(value) => {
            draft.set(value);
            error.set(null);
          }}
          onSubmit={play}
        />

        <If when={error()}>
          <Text
            testID="direct-play-error"
            role="alert"
            accessibilityLiveRegion="polite"
            class="text-sm text-destructive"
          >
            {error()}
          </Text>
        </If>

        <If when={props.onPlayDirect === undefined && error() === null}>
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
}) {
  return (
    <View class="w-full flex-col gap-4">
      <ProxySettingsSection
        loadProxySettings={props.loadProxySettings}
        saveProxySettings={props.saveProxySettings}
      />
      <IptvSourceSettingsSection />
      <DirectPlaybackSettingsSection onPlayDirect={props.onPlayDirect} />
    </View>
  );
}
