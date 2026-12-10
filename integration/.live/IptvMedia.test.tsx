import { expect, open, test } from "nsh/test";
import type { App } from "nsh/test";

// 显式运行：在项目根目录执行
// nsh test integration/.live/IptvMedia.test.tsx --target windows
// 默认 headless 只扫描非隐藏目录，不会发现本文件。
const PLAYLIST_URL = "http://127.0.0.1:18914/iptv-media.m3u8";

function mediaProgressSeconds(app: App): number | null {
  const label = app.texts().find((text) => text.includes("媒体进度："));
  const match = label ? /媒体进度：\s*(\d+\.\d{2}) 秒/.exec(label) : null;
  if (!match) {
    return null;
  }
  return Number.parseFloat(match[1]!);
}

function releasedMediaPorts(app: App): number | null {
  const label = app.texts().find((text) => text.startsWith("已释放媒体端口："));
  const match = label ? /已释放媒体端口：\s*(\d+)/.exec(label) : null;
  return match ? Number.parseInt(match[1]!, 10) : null;
}

async function closePlayer(app: App, expectedReleased: number): Promise<void> {
  await app.hover("id:iptv-player-stage");
  await app.press("id:iptv-player-back");
  await app.waitUntil(() => !app.shows("id:iptv-player"), { timeout: 5_000 });
  await app.waitUntil(() => (releasedMediaPorts(app) ?? 0) >= expectedReleased, { timeout: 5_000 });
  expect(mediaProgressSeconds(app)).toBe(null);
}

test("正式 IptvPage 通过真实 native 扩展播放本机 IPTV MP4 与带头 HLS", async () => {
  const app = await open("../IptvMedia.tsx", {
    network: "live",
    width: 1280,
    height: 720,
    colorScheme: "dark",
    host: { params: { playlistUrl: PLAYLIST_URL } },
  });

  await app.waitFor("id:iptv-page", { timeout: 10_000 });
  await app.waitFor("text:集成测试频道", { timeout: 20_000 });
  await app.waitFor("text:带头频道");
  await app.waitFor("text:带头 HLS 频道");
  expect(app.shows("id:iptv-integration-banner")).toBe(true);

  const loadedTexts = app.texts();
  expect(loadedTexts).toContain(`实际来源：${PLAYLIST_URL}`);
  expect(loadedTexts.some((text) => text.startsWith("页面来源：https://iptv-org.github.io/"))).toBe(
    true,
  );
  expect(loadedTexts).toContain("native 扩展载入次数：1");
  expect(loadedTexts).toContain("native 扩展频道数：3");
  expect(loadedTexts).toContain("2 个频道需要请求头");
  expect(loadedTexts).toContain("3 个可原生播放");

  console.log("本机播放列表已载入，打开 MP4 频道");
  await app.press("id:iptv-channel-0");
  await app.waitFor("id:iptv-native-video", { timeout: 20_000 });

  console.log("播放器已挂载，等待媒体进度");
  await app.waitUntil(() => (mediaProgressSeconds(app) ?? 0) >= 0.8, { timeout: 30_000 });
  const firstProgress = mediaProgressSeconds(app)!;
  await app.waitUntil(() => (mediaProgressSeconds(app) ?? 0) > firstProgress + 0.4, {
    timeout: 15_000,
  });
  expect(mediaProgressSeconds(app)!).toBeGreaterThan(firstProgress);
  console.log(`MP4 进度 ${firstProgress} → ${mediaProgressSeconds(app)} 秒，返回频道列表`);

  await closePlayer(app, 1);

  await app.press("id:iptv-channel-1");
  await app.waitFor("id:iptv-native-video");
  await app.waitUntil(() => (mediaProgressSeconds(app) ?? 0) >= 0.8, { timeout: 30_000 });
  const headedProgress = mediaProgressSeconds(app)!;
  await app.waitUntil(() => (mediaProgressSeconds(app) ?? 0) > headedProgress + 0.4, {
    timeout: 15_000,
  });
  console.log(`带头 MP4 进度 ${headedProgress} → ${mediaProgressSeconds(app)} 秒`);

  await closePlayer(app, 2);

  console.log("打开带请求头 HLS 频道");
  await app.press("id:iptv-channel-2");
  await app.waitFor("id:iptv-native-video", { timeout: 20_000 });
  await app.waitUntil(() => (mediaProgressSeconds(app) ?? 0) >= 0.8, { timeout: 30_000 });
  const hlsProgress = mediaProgressSeconds(app)!;
  await app.waitUntil(() => (mediaProgressSeconds(app) ?? 0) > hlsProgress + 0.4, {
    timeout: 15_000,
  });
  console.log(`带头 HLS 进度 ${hlsProgress} → ${mediaProgressSeconds(app)} 秒`);

  await closePlayer(app, 3);
  console.log("三次播放的端口都已关闭，开始测试频道探测");
  await app.type("id:iptv-search", "集成测试频道");
  await app.waitUntil(() => !app.shows("text:带头频道"), { timeout: 5_000 });
  await app.press("id:iptv-check");
  await app.waitFor("text:已检测 1 个频道", { timeout: 20_000 });
  expect(app.texts().some((text) => text.startsWith("网络可达"))).toBe(true);
}, 150_000);
