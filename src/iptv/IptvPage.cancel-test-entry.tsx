import { mount, signal, Text, View } from "nsh";
import { mediaPreview } from "../iptvNative";
import { Button } from "../ui";
import { IptvPage } from "./IptvPage";
import type {
  IptvChannel,
  IptvChannelAvailability,
  IptvChannelCheck,
} from "./types";

const CHANNELS: IptvChannel[] = Array.from({ length: 30 }, (_, index) => ({
  id: `batch-${index + 1}`,
  name: `批次频道 ${index + 1}`,
  group: "批次",
  logo: null,
  url: `https://example.com/batch-${index + 1}.m3u8`,
  protocol: "hls",
  headers: {},
}));

function TestEntry() {
  const calls = signal<string[]>([]);
  const mounted = signal(true);
  const firstBatchStarted = signal(false);
  const firstBatchFinished = signal(false);
  let releaseBatch: () => void = () => {};
  const batchGate = new Promise<void>((resolve) => {
    releaseBatch = resolve;
  });

  async function loadPlaylist(): Promise<IptvChannel[]> {
    calls.update((current) => [...current, "load"]);
    return CHANNELS;
  }

  async function checkChannels(checks: IptvChannelCheck[]): Promise<IptvChannelAvailability[]> {
    calls.update((current) => [...current, `batch:${checks.length}`]);
    firstBatchStarted.set(true);
    try {
      await batchGate;
      return checks.map((check) => ({
        url: check.url,
        available: true,
        latencyMs: 80,
        httpStatus: 200,
        message: null,
      }));
    } finally {
      firstBatchFinished.set(true);
    }
  }

  return (
    <View class="min-h-0 flex-1 flex-col">
      <View class="flex-row items-start justify-between gap-4 border-b border-border px-5 py-2">
        <Text testID="iptv-cancel-test-calls" class="min-w-0 flex-1 text-sm text-muted-foreground">
          {calls().join(" | ")}
        </Text>
        <Button
          label="卸载检测中的页面"
          size="sm"
          accessibilityLabel="卸载检测中的页面"
          testID="iptv-cancel-test-unmount"
          onPress={() => mounted.set(false)}
        />
        <Button
          label="完成第一批检测"
          size="sm"
          accessibilityLabel="完成第一批检测"
          testID="iptv-cancel-test-release-batch"
          onPress={() => releaseBatch()}
        />
      </View>
      <If when={firstBatchStarted()}>
        <Text testID="iptv-cancel-test-first-batch" class="px-5 py-1 text-sm text-primary">
          第一批已发出
        </Text>
      </If>
      <If when={firstBatchFinished()}>
        <Text testID="iptv-cancel-test-first-batch-finished" class="px-5 py-1 text-sm text-primary">
          第一批已完成
        </Text>
      </If>
      <If when={mounted()}>
        <IptvPage loadPlaylist={loadPlaylist} checkChannels={checkChannels} mediaPreview={mediaPreview} />
      </If>
    </View>
  );
}

mount(() => <TestEntry />);
