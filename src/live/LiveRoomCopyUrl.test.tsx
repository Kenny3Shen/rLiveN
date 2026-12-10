import { expect, open, test } from "nsh/test";

const PUBLIC_ONLINE_URL = "https://live.example.com/rooms/100?from=public";
const PUBLIC_OFFLINE_URL = "https://live.example.com/rooms/100/offline?from=public";

async function feedbackForClipboardResult(
  writeText: () => Promise<string>,
): Promise<string | undefined> {
  const app = await open("./LiveRoomCopyUrl.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
    modules: {
      nsh: {
        "Clipboard.writeText": writeText,
      },
    },
  });

  await app.waitFor("id:live-copy-room-url");
  await app.press("id:live-copy-room-url");
  await app.waitFor("id:live-copy-room-url-feedback");
  return app.accessibility("id:live-copy-room-url-feedback")?.name;
}

test("复制房间链接只写公开地址，并在换房后清除旧反馈", async () => {
  const app = await open("./LiveRoomCopyUrl.test-entry.tsx", {
    platform: "windows",
    width: 1200,
    height: 800,
    clipboard: "旧的剪贴板内容",
  });

  await app.waitFor("id:live-copy-room-url");
  expect(app.enabled("id:live-copy-room-url")).toBe(true);
  await app.press("id:live-copy-room-url");
  await app.waitFor("id:live-copy-room-url-feedback");
  expect(app.accessibility("id:live-copy-room-url-feedback")?.name).toBe(
    "复制请求已发送，请确认剪贴板内容",
  );
  expect(app.clipboardItem()?.text).toBe(PUBLIC_ONLINE_URL);

  await app.press("id:live-copy-test-offline");
  await app.waitFor("id:live-room-offline");
  expect(app.shows("id:live-copy-room-url-feedback")).toBe(false);
  expect(app.enabled("id:live-copy-room-url")).toBe(true);
  await app.press("id:live-copy-room-url");
  await app.waitFor("id:live-copy-room-url-feedback");
  expect(app.clipboardItem()?.text).toBe(PUBLIC_OFFLINE_URL);

  await app.press("id:live-copy-test-missing");
  await app.waitUntil(() => !app.enabled("id:live-copy-room-url"));
  expect(app.shows("id:live-copy-room-url-feedback")).toBe(false);
  await expect(app.press("id:live-copy-room-url")).rejects.toMatchObject({
    code: "ERR_NSH_TEST_DISABLED",
  });
  expect(app.clipboardItem()?.text).toBe(PUBLIC_OFFLINE_URL);
}, 15_000);

test("复制反馈区分写入、请求、拒绝与剪贴板异常", async () => {
  expect(await feedbackForClipboardResult(async () => "written")).toBe(
    "房间链接已复制",
  );
  expect(await feedbackForClipboardResult(async () => "requested")).toBe(
    "复制请求已发送，请确认剪贴板内容",
  );
  expect(await feedbackForClipboardResult(async () => "failed")).toBe(
    "复制房间链接失败，请重试。",
  );
  expect(
    await feedbackForClipboardResult(async () => {
      throw new Error("clipboard unavailable");
    }),
  ).toBe("无法访问剪贴板，请重试。");
}, 15_000);
