import { mount, platform, setColorScheme, signal, Text, View } from "nsh";
import { mediaPreview } from "../iptvNative";
import { Button } from "../ui";
import { IptvPage } from "./IptvPage";
import type {
  IptvChannel,
  IptvChannelAvailability,
  IptvChannelCheck,
} from "./types";

const CHANNELS: IptvChannel[] = [
  {
    id: "news",
    name: "新闻直播",
    group: "新闻",
    logo: null,
    url: "https://example.com/news.m3u8",
    protocol: "hls",
    headers: {},
  },
  {
    id: "sports",
    name: "体育直播",
    group: "体育",
    logo: null,
    url: "https://example.com/sports.flv",
    protocol: "flv",
    headers: {},
  },
  {
    id: "headed",
    name: "带请求头的直播",
    group: "新闻;Documentary;Entertainment;Lifestyle",
    logo: null,
    url: "https://example.com/headed.m3u8",
    protocol: "hls",
    headers: {
      "User-Agent": "NativeTest/1.0",
      Referer: "https://example.com/portal",
    },
  },
  {
    id: "movie",
    name: "电影点播",
    group: "点播",
    logo: null,
    url: "https://example.com/movie.mp4",
    protocol: "native",
    headers: {},
  },
  {
    id: "m4v",
    name: "M4V 点播",
    group: "点播",
    logo: null,
    url: "https://example.com/movie.m4v",
    protocol: "native",
    headers: {},
  },
];

function headersText(headers: Record<string, string>): string {
  const entries = Object.entries(headers);
  return entries.length === 0
    ? "none"
    : entries.map(([name, value]) => `${name}=${value}`).join(",");
}

function availabilityFor(check: IptvChannelCheck): IptvChannelAvailability {
  if (check.url.includes("sports")) {
    return {
      url: check.url,
      available: false,
      latencyMs: 35,
      httpStatus: 404,
      message: "HTTP 404",
    };
  }
  return {
    url: check.url,
    available: true,
    latencyMs: 120,
    httpStatus: 200,
    message: null,
  };
}

function TestEntry() {
  setColorScheme("system");
  const calls = signal<string[]>([]);
  const mounted = signal(true);
  const nested = signal(false);
  const customUrl = signal<string | null>("https://example.test/first.m3u");

  function record(call: string) {
    calls.update((current) => [...current, call]);
  }

  async function loadPlaylist(url: string, forceRefresh = false): Promise<IptvChannel[]> {
    record(`load:${url}${forceRefresh ? "|refresh" : ""}`);
    return CHANNELS;
  }

  async function checkChannels(checks: IptvChannelCheck[]): Promise<IptvChannelAvailability[]> {
    for (const check of checks) {
      record(`check:${check.url}|headers=${headersText(check.headers)}`);
    }
    return checks.map(availabilityFor);
  }

  return (
    <View class="min-h-0 flex-1 flex-col">
      <View class="h-16 shrink-0 flex-row items-start justify-between gap-4 overflow-hidden border-b border-border px-5 py-2">
        <Text testID="iptv-test-calls" class="min-w-0 flex-1 text-sm text-muted-foreground">
          {nested() ? "隐藏底栏 " : ""}{calls().join(" || ")}
        </Text>
        <If when={platform.desktop}>
          <Button label="更新自定义源地址" size="sm" testID="iptv-test-update-custom-source"
            onPress={() => customUrl.set("https://example.test/updated.m3u")} />
          <Button label="清除自定义源地址" size="sm" testID="iptv-test-clear-custom-source"
            onPress={() => customUrl.set(null)} />
        </If>
        <Button
          label="卸载 IPTV 测试页面"
          size="sm"
          accessibilityLabel="卸载 IPTV 测试页面"
          testID="iptv-test-unmount"
          onPress={() => mounted.set(false)}
        />
      </View>
      <If when={mounted()}>
        <IptvPage
          onMobilePlayerChange={nested.set}
          mediaPreview={mediaPreview}
          loadPlaylist={loadPlaylist}
          checkChannels={checkChannels}
          customSourceUrl={customUrl()}
        />
      </If>
    </View>
  );
}

mount(() => <TestEntry />);
