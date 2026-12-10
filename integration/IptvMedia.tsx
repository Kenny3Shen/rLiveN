import { host, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { IptvPage } from "../src/iptv/IptvPage";
import { checkChannels, loadPlaylist, mediaPreview } from "../src/iptvNative";
import type { IptvPageProps } from "../src/iptv/types";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function localPlaylistUrl(): string {
  const value = host.params.playlistUrl;
  return typeof value === "string" ? value.trim() : "";
}

function isLocalPlaylistUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function IntegrationConfigError(props: { message: string }) {
  return (
    <View testID="iptv-integration-invalid" class="flex-1 items-center justify-center gap-2 p-6">
      <Text role="header" class="text-lg font-semibold text-foreground">
        本机 IPTV 集成测试未配置
      </Text>
      <Text class="max-w-xl text-center text-sm text-muted-foreground">{props.message}</Text>
    </View>
  );
}

function IptvIntegration() {
  const playlistUrl = localPlaylistUrl();
  if (!isLocalPlaylistUrl(playlistUrl)) {
    return (
      <IntegrationConfigError message="请通过 host.params.playlistUrl 注入只绑定在本机回环地址上的 HTTP M3U 播放列表。" />
    );
  }

  const pageSource = signal("");
  const loads = signal(0);
  const channelCount = signal<number | null>(null);
  const loadError = signal<string | null>(null);
  const mediaTime = signal<number | null>(null);
  const mediaEvents = signal(0);
  const released = signal(0);
  const mediaProgressText = () => {
    const value = mediaTime();
    return value === null ? "等待" : `${value.toFixed(2)} 秒`;
  };

  const injectedLoadPlaylist: IptvPageProps["loadPlaylist"] = async (pageUrl) => {
    pageSource.set(pageUrl);
    loads.update((value) => value + 1);
    loadError.set(null);
    try {
      const channels = await loadPlaylist(playlistUrl);
      channelCount.set(channels.length);
      return channels;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      loadError.set(message);
      throw error;
    }
  };

  return (
    <View class="min-h-0 flex-1 flex-col bg-background">
      <View testID="iptv-integration-banner" class="gap-1 border-b border-border bg-card px-5 py-2">
        <Text role="header" class="text-sm font-semibold text-foreground">
          本机 IPTV 集成测试
        </Text>
        <Text testID="iptv-integration-page-source" class="text-sm text-muted-foreground">
          页面来源：{pageSource() || "尚未请求"}
        </Text>
        <Text testID="iptv-integration-local-source" class="text-sm text-muted-foreground">
          实际来源：{playlistUrl}
        </Text>
        <View class="flex-row flex-wrap items-center gap-x-4 gap-y-1">
          <Text testID="iptv-integration-loads" class="text-sm text-muted-foreground">
            native 扩展载入次数：{loads()}
          </Text>
          <Text testID="iptv-integration-channels" class="text-sm text-muted-foreground">
            native 扩展频道数：{channelCount() ?? "尚未载入"}
          </Text>
          <Text testID="iptv-integration-media-time" class="text-sm text-muted-foreground">
            媒体进度：{mediaProgressText()}（{mediaEvents()} 次）
          </Text>
          <Text testID="iptv-integration-released">已释放媒体端口：{released()}</Text>
          {loadError() ? (
            <Text testID="iptv-integration-error" class="text-sm text-destructive">
              载入失败：{loadError()}
            </Text>
          ) : null}
        </View>
      </View>
      <IptvPage
        mediaPreview={{
          open: async (channel) => {
            mediaTime.set(null);
            const url = await mediaPreview.open(channel);
            try {
              if (!(await fetch(url, { method: "HEAD" })).ok) throw new Error("媒体端口未就绪");
              return url;
            } catch (error) { mediaPreview.close(url); throw error; }
          },
          close: (url) => {
            mediaTime.set(null);
            mediaPreview.close(url);
            const checkClosed = async () => {
              for (let attempt = 0; attempt < 10; attempt++) {
                await new Promise<void>((resolve) => setTimeout(resolve, 100));
                try { await fetch(url, { method: "HEAD" }); }
                catch { released.update((count) => count + 1); return; }
              }
            };
            void checkClosed();
          },
        }}
        loadPlaylist={injectedLoadPlaylist}
        checkChannels={checkChannels}
        onMediaProgress={({ currentTime }) => {
          mediaTime.set(currentTime);
          mediaEvents.update((value) => value + 1);
        }}
      />
    </View>
  );
}

mount(() => (
  <Window
    id="main"
    title="rLive IPTV 集成测试"
    titleBar={{ style: "hidden", height: 36 }}
    defaultSize={{ width: 1280, height: 720 }}
    minSize={{ width: 960, height: 600 }}
  >
    <IptvIntegration />
  </Window>
));
