import { expect, open, test } from "nsh/test";

const PAGE = {
  items: [{
    id: "comment-1",
    author: "评论用户",
    content: "查看 http://main.example/page，链接后有标点。",
    createdAt: 0,
    likeCount: 0,
    isUploader: false,
    likedByUp: false,
    pictures: [] as string[],
    replies: [{
      id: "reply-1",
      author: "回复用户",
      content: "https://reply.example/thread.",
      createdAt: 0,
      likeCount: 0,
      isUploader: false,
      likedByUp: false,
      pictures: [] as string[],
      replies: [],
      replyCount: 0,
    }],
    replyCount: 1,
  }],
  hasMore: false,
  total: 1,
  nextPage: null,
};

function openComments(
  page = PAGE,
  loadReplies = async () => ({ ...page, items: page.items[0].replies }),
  imageSource: (url: string) => Promise<string | null> = async () => null,
  loadComments: (kind: string, id: string, pageNumber: number, order: string) => Promise<typeof PAGE> = async () => page,
  reducedMotion = false,
) {
  return open("./VideoComments.test-entry.tsx", {
    platform: "windows",
    reducedMotion,
    width: 340,
    height: 700,
    modules: {
      "rlive-native": {
        "Video.comments": loadComments,
        "Video.commentReplies": loadReplies,
        "ImageCache.source": imageSource,
      },
    },
  });
}

test("一级评论、楼主原文和楼层回复的发布时间与用户名左对齐并位于下方", async () => {
  const comment = PAGE.items[0];
  const reply = { ...comment.replies[0], createdAt: new Date(2020, 0, 2, 12).getTime() / 1000 };
  const parent = { ...comment, createdAt: new Date(2020, 0, 1, 12).getTime() / 1000, isUploader: true, replies: [reply] };
  const app = await openComments({ ...PAGE, items: [parent] });
  function checkDate(author: string, date: string) {
    const name = app.layout(`text:${author}`)!;
    const time = app.layout(`text:${date}`)!;
    expect(time.x).toBe(name.x);
    expect(time.y).toBeGreaterThanOrEqual(name.y + name.height);
  }
  await app.waitFor("id:video-comment-content-comment-1");
  checkDate(parent.author, "2020-01-01");
  await app.press("label:查看全部 1 条回复");
  await app.waitFor("id:video-comment-content-reply-1");
  checkDate(parent.author, "2020-01-01");
  checkDate(reply.author, "2020-01-02");
});

test("评论排序往返切换时，标题和按钮都显示当前排序", async () => {
  const orders: string[] = [];
  const app = await openComments(PAGE, undefined, undefined, async (_kind, _id, _page, order) => {
    orders.push(order);
    return PAGE;
  });
  await app.waitFor("id:video-comment-content-comment-1");
  await app.waitFor("text:最热评论");
  const toggle = "id:comment-sort-toggle";
  const title = app.layout("id:comment-sort-title")!;
  expect(app.layout(toggle)!.x).toBeGreaterThan(title.x + title.width);
  expect(app.texts()).toContain("最热");
  await app.press("role:button[切换评论排序，当前为最热]");
  await app.waitFor("text:最新评论");
  expect(app.texts()).toContain("最新");
  await app.waitFor("id:video-comment-content-comment-1");
  await app.press("role:button[切换评论排序，当前为最新]");
  await app.waitFor("text:最热评论");
  await app.waitFor("role:button[切换评论排序，当前为最热]");
  expect(app.texts()).toContain("最热");
  await app.waitUntil(() => orders.length === 3);
  expect(orders).toEqual(["hot", "time", "hot"]);
});

test("评论配图可直接预览，并用箭头、方向键和原生菜单操作", async () => {
  const pictures = [
    "https://i0.hdslb.com/first.jpg?sign=one",
    "https://i0.hdslb.com/second.jpg?sign=two",
    "https://i0.hdslb.com/third.jpg?sign=three",
  ];
  const app = await openComments({ ...PAGE, items: [{ ...PAGE.items[0], pictures }] });
  await app.waitFor("id:comment-image-0");
  await app.press("id:comment-image-1");
  await app.waitFor("id:comment-image-overlay");
  expect(app.shows("label:评论图片 2 / 3")).toBe(true);
  await app.press("id:comment-image-prev");
  await app.waitFor("label:评论图片 1 / 3");
  await app.keyboard.press("right");
  await app.waitFor("label:评论图片 2 / 3");
  await app.press("id:comment-image-next");
  await app.waitFor("label:评论图片 3 / 3");
  await app.keyboard.press("right");
  expect(app.shows("label:评论图片 3 / 3")).toBe(true);
  await app.keyboard.press("end");
  expect(app.shows("label:评论图片 3 / 3")).toBe(true);
  await app.keyboard.press("home");
  await app.waitFor("label:评论图片 1 / 3");
  await app.keyboard.press("left");
  expect(app.shows("label:评论图片 1 / 3")).toBe(true);
  await app.keyboard.press("right");
  await app.waitFor("label:评论图片 2 / 3");
  await app.rightClick("id:comment-image-preview");
  expect(app.shows("label:在浏览器中打开原图")).toBe(true);
  await app.press("id:comment-image-open-external");
  expect(app.openedUrls()).toEqual([pictures[1]]);
  expect(app.shows("label:评论图片 2 / 3")).toBe(true);
  await app.press("id:comment-image-close");
  expect(app.shows("id:comment-image-overlay")).toBe(false);
});

test("单张评论配图不显示切图入口，键盘不越界", async () => {
  const pictures = ["https://i0.hdslb.com/only.jpg?sign=one"];
  const app = await openComments({ ...PAGE, items: [{ ...PAGE.items[0], pictures }] });
  await app.press("id:comment-image-0");
  await app.waitFor("id:comment-image-overlay");
  expect(app.shows("id:comment-image-prev")).toBe(false);
  expect(app.shows("id:comment-image-next")).toBe(false);
  await app.press("id:comment-image-preview");
  expect(app.shows("id:comment-image-overlay")).toBe(true);
  await app.keyboard.press("left");
  await app.keyboard.press("right");
  await app.keyboard.press("home");
  await app.keyboard.press("end");
  expect(app.shows("label:评论图片 1 / 1")).toBe(true);
  await app.keyboard.press("shift+f10");
  await app.waitFor("id:comment-image-open-external");
  await app.keyboard.press("enter");
  expect(app.openedUrls()).toEqual(pictures);
});

test("楼层中关闭配图预览保留当前楼层和原评论", async () => {
  const pictures = ["https://i0.hdslb.com/parent.jpg"];
  const app = await openComments({ ...PAGE, items: [{ ...PAGE.items[0], pictures }] });
  await app.press("label:查看全部 1 条回复");
  await app.waitFor("id:video-comment-parent-content");
  await app.press("id:comment-image-0");
  await app.waitFor("id:comment-image-overlay");
  await app.keyboard.press("escape");
  await app.waitFor("id:video-comment-parent-content");
  await app.press("label:返回评论");
  await app.waitFor("id:video-comment-content-comment-1");
});

test("多张评论图片可用横向滚动切换，并在首尾停止", async () => {
  const pictures = [
    "https://i0.hdslb.com/wheel-first.jpg?sign=one",
    "https://i0.hdslb.com/wheel-second.jpg?sign=two",
  ];
  const app = await openComments({ ...PAGE, items: [{ ...PAGE.items[0], pictures }] });
  await app.press("id:comment-image-0");
  await app.waitFor("label:评论图片 1 / 2");
  await app.wheel("id:comment-image-preview", { x: 60 });
  await app.waitFor("label:评论图片 2 / 2");
  await app.wheel("id:comment-image-preview", { x: 60 });
  expect(app.shows("label:评论图片 2 / 2")).toBe(true);
  await app.wheel("id:comment-image-preview", { x: -60 });
  await app.waitFor("label:评论图片 1 / 2");
  await app.wheel("id:comment-image-preview", { x: -60 });
  expect(app.shows("label:评论图片 1 / 2")).toBe(true);
});

test("评论大图的解码尺寸覆盖 400% 缩放，画布仍保持原尺寸", async () => {
  const pictures = ["https://i0.hdslb.com/detail.jpg"];
  const app = await openComments({ ...PAGE, items: [{ ...PAGE.items[0], pictures }] });
  await app.press("id:comment-image-0");
  await app.waitFor("id:comment-image-preview");
  const canvas = app.layout("id:comment-image-preview")!;
  const image = app.layout("id:comment-image-target")!;
  expect(canvas.width).toBeGreaterThan(0);
  expect(canvas.width).toBeLessThanOrEqual(340);
  expect(Math.abs(image.width / 4 - canvas.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(image.height / 4 - canvas.height)).toBeLessThanOrEqual(1);
});

test("减少动态效果时仍能横拖切图，调整窗口后预览不重置，关闭后可重新选择", async () => {
  const pictures = ["https://i0.hdslb.com/first.jpg", "https://i0.hdslb.com/second.jpg"];
  const app = await openComments({ ...PAGE, items: [{ ...PAGE.items[0], pictures }] }, undefined, undefined, undefined, true);
  await app.press("id:comment-image-0");
  await app.drag("id:comment-image-preview", { x: -90 });
  await app.waitFor("label:评论图片 2 / 2");
  await app.setViewport(960, 600);
  await app.setColorScheme("dark");
  const preview = app.layout("id:comment-image-preview")!;
  expect(preview.width).toBeGreaterThan(900);
  expect(preview.height).toBeGreaterThan(500);
  expect(app.shows("label:评论图片 2 / 2")).toBe(true);
  await app.keyboard.press("escape");
  await app.press("id:comment-image-0");
  await app.waitFor("label:评论图片 1 / 2");
});

test("评论图片横拖切图，短拖、垂直拖动和边界处不切换", async () => {
  const pictures = [
    "https://i0.hdslb.com/first.jpg?sign=one",
    "https://i0.hdslb.com/second.jpg?sign=two",
    "https://i0.hdslb.com/third.jpg?sign=three",
  ];
  const app = await openComments({ ...PAGE, items: [{ ...PAGE.items[0], pictures }] });
  await app.press("id:comment-image-1");
  await app.waitFor("label:评论图片 2 / 3");
  await app.drag("id:comment-image-preview", { x: -30, y: 0 });
  expect(app.shows("label:评论图片 2 / 3")).toBe(true);
  await app.drag("id:comment-image-preview", { x: 0, y: 90 });
  expect(app.shows("label:评论图片 2 / 3")).toBe(true);
  await app.drag("id:comment-image-preview", { x: -90, y: 0 });
  await app.waitFor("label:评论图片 3 / 3");
  await app.drag("id:comment-image-preview", { x: -90, y: 0 });
  expect(app.shows("label:评论图片 3 / 3")).toBe(true);
  await app.drag("id:comment-image-preview", { x: 90, y: 0 });
  await app.drag("id:comment-image-preview", { x: 90, y: 0 });
  await app.waitFor("label:评论图片 1 / 3");
  await app.drag("id:comment-image-preview", { x: 90, y: 0 });
  expect(app.shows("label:评论图片 1 / 3")).toBe(true);
});

test("评论图片连续切换不重建整套控件，加载和失败只跟随选中图片", async () => {
  const pictures = [
    "https://i0.hdslb.com/first.jpg?sign=one",
    "https://i0.hdslb.com/second.jpg?sign=two",
    "https://i0.hdslb.com/third.jpg?sign=three",
    "https://i0.hdslb.com/fourth.jpg?sign=four",
  ];
  const app = await openComments({ ...PAGE, items: [{ ...PAGE.items[0], pictures }] });
  await app.press("id:comment-image-1");
  await app.waitFor("label:正在加载评论图片");
  const preview = "id:comment-image-preview";
  const bounds = app.layout(preview);
  const mounts = app.workCounts().mountItems;
  await app.keyboard.press("right");
  await app.keyboard.press("left");
  await app.keyboard.press("right");
  expect(app.workCounts().mountItems - mounts).toBeLessThan(120);
  expect(app.layout(preview)).toEqual(bounds);
  expect(app.accessibility(preview)?.name).toBe("评论图片 3 / 4");
  await app.failImages(pictures[1]);
  expect(app.accessibility(preview)?.busy).toBe(true);
  await app.failImages(pictures[2]);
  await app.waitFor("text:图片加载失败");
  expect(app.accessibility(preview)?.busy).toBe(false);
  await app.keyboard.press("home");
  await app.waitFor("label:评论图片 1 / 4");
  expect(app.shows("text:图片加载失败")).toBe(false);
  expect(app.accessibility(preview)?.busy).toBe(true);
});

test("评论图片加载失败时可切图，点击重试重新加载，并可打开原图和关闭", async () => {
  const pictures = ["https://i0.hdslb.com/broken.jpg?sign=one", "https://i0.hdslb.com/ok.jpg?sign=two"];
  const app = await openComments({ ...PAGE, items: [{ ...PAGE.items[0], pictures }] });
  await app.failImages(pictures[0]);
  await app.press("id:comment-image-0");
  await app.waitFor("text:图片加载失败");
  await app.keyboard.press("right");
  await app.waitFor("label:评论图片 2 / 2");
  expect(app.shows("label:正在加载评论图片")).toBe(true);
  await app.press("id:comment-image-prev");
  await app.waitFor("text:图片加载失败");
  await app.press("id:comment-image-retry");
  await app.waitFor("label:正在加载评论图片");
  expect(app.shows("text:图片加载失败")).toBe(false);
  await app.rightClick("id:comment-image-preview");
  await app.waitFor("id:comment-image-open-external");
  expect(app.shows("label:在浏览器中打开原图")).toBe(true);
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:comment-image-open-external"));
  expect(app.shows("id:comment-image-overlay")).toBe(true);
  await app.rightClick("id:comment-image-preview");
  await app.press("id:comment-image-open-external");
  expect(app.openedUrls()).toEqual([pictures[0]]);
  await app.keyboard.press("escape");
  expect(app.shows("id:comment-image-overlay")).toBe(false);
});

test("评论、回复预览和楼层各自显示 UP 主点赞，区分 UP 主身份和普通点赞", async () => {
  const root = PAGE.items[0];
  const liked = { ...root.replies[0], likedByUp: true };
  const other = { ...root.replies[0], id: "reply-2", isUploader: true, likeCount: 9 };
  const comment = { ...root, likeCount: 5, likedByUp: true, replies: [liked, other], replyCount: 2 };
  const app = await openComments({ ...PAGE, items: [comment] });
  const badges = () => app.texts().filter((text) => text === "up主觉得很赞");
  await app.waitFor("id:video-comment-reply-preview-reply-2");
  expect(app.shows("label:5 次点赞")).toBe(true);
  expect(badges()).toHaveLength(2);
  await app.press("label:查看全部 2 条回复");
  await app.waitFor("id:video-comment-content-reply-2");
  expect(app.shows("label:9 次点赞")).toBe(true);
  expect(app.shows("text:UP")).toBe(true);
  expect(badges()).toHaveLength(2);
});

test("评论与回复预览共用 B 站和 AcFun 表情请求，进入楼层仍显示图片并保留链接与时间跳转", async () => {
  const bilibili = { text: "[赞]", url: "https://i0.hdslb.com/emote.png" };
  const acfun = {
    text: "[emot=acfun,2791/]",
    url: "https://tx-free-imgs2.acfun.cn/bs2/zt-image-host/08c99887e9081099f48cec02",
  };
  const emotes = [bilibili, acfun];
  const reply = { ...PAGE.items[0].replies[0], content: `${bilibili.text}${acfun.text}`, emotes };
  const content = `[赞][赞]${acfun.text} 01:06\nhttps://example.com/?q=[赞]`;
  const comment = { ...PAGE.items[0], content, emotes, replies: [reply] };
  const requests: string[] = [];
  const app = await openComments({ ...PAGE, items: [comment] }, undefined, async (source) => {
    requests.push(source);
    return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  });
  await app.waitFor("id:video-comment-content-comment-1:emote:0");
  await app.waitFor("id:video-comment-content-comment-1:emote:1");
  await app.waitFor("id:video-comment-content-comment-1:emote:2");
  await app.waitFor("id:video-comment-reply-preview-reply-1:emote:0");
  await app.waitFor("id:video-comment-reply-preview-reply-1:emote:1");
  expect(requests).toEqual([bilibili.url, acfun.url]);
  expect(app.accessibility("id:video-comment-content-comment-1:emote:0")?.name).toBe(bilibili.text);
  expect(app.accessibility("id:video-comment-content-comment-1:emote:2")?.name).toBe(acfun.text);
  await app.press("label:跳到 01:06");
  await app.press("text:https://example.com/?q=[赞]");
  expect(app.openedUrls()).toEqual(["https://example.com/?q=[赞]"]);
  expect(app.accessibility("id:comment-targets")?.name).toBe("66");
  await app.press("label:查看全部 1 条回复");
  await app.waitFor("id:video-comment-parent-content:emote:0");
  await app.waitFor("id:video-comment-parent-content:emote:2");
  await app.waitFor("id:video-comment-content-reply-1:emote:0");
  await app.waitFor("id:video-comment-content-reply-1:emote:1");
});

test("表情缓存返回空或请求失败时保留原文，不请求未知表情", async () => {
  const emotes = [
    { text: "[赞]", url: "https://i0.hdslb.com/like.png" },
    { text: "[笑]", url: "https://i0.hdslb.com/laugh.png" },
    { text: "[未使用]", url: "https://i0.hdslb.com/unused.png" },
  ];
  const content = "看[赞][笑][未知]";
  const comment = { ...PAGE.items[0], content, emotes };
  const requests: string[] = [];
  const app = await openComments({ ...PAGE, items: [comment] }, undefined, async (url) => {
    requests.push(url);
    if (url === emotes[0].url) throw new Error("网络不可用");
    return null;
  });
  await app.waitUntil(() => requests.length >= 2);
  await app.waitFor(content);
  expect(requests).toEqual([emotes[0].url, emotes[1].url]);
});

test("评论正文与回复预览中的 HTTP(S) 链接可点击打开", async () => {
  const app = await openComments();
  await app.waitFor("id:video-comment-content-comment-1");
  await app.press("text:http://main.example/page");
  await app.press("text:https://reply.example/thread");
  await app.press("label:查看全部 1 条回复");
  await app.waitFor("id:video-comment-content-reply-1");
  await app.press("text:https://reply.example/thread");
  await app.press("text:http://main.example/page");
  expect(app.openedUrls()).toEqual([
    "http://main.example/page",
    "https://reply.example/thread",
    "https://reply.example/thread",
    "http://main.example/page",
  ]);
});

test("置顶评论中每个中文方括号时间点都能独立跳转", async () => {
  const times = ["00:05", "01:06", "01:39", "02:53", "03:51", "04:24", "04:55", "07:12", "08:37", "09:03", "09:22"];
  const content = times.map((time, index) => `【${time}】 ${index + 1}. 视频章节`).join("\n");
  const app = await openComments({ ...PAGE, items: [{ ...PAGE.items[0], content }] });
  await app.waitFor("id:video-comment-content-comment-1");
  for (const time of times) await app.press(`role:button[跳到 ${time}]`);
  expect(app.accessibility("id:comment-targets")?.name).toBe("5,66,99,173,231,264,295,432,517,543,562");
});

test("回复预览、楼主原文与完整回复的时间点可跳转，网址中的时间不拆分", async () => {
  const comment = PAGE.items[0];
  const reply = { ...comment.replies[0], content: "开头0:00再看1：23" };
  const content = "【01:06】 https://example.com/?t=02:53";
  const app = await openComments({ ...PAGE, items: [{ ...comment, content, replies: [reply] }] });
  await app.waitFor("id:video-comment-content-comment-1");
  await app.press("text:https://example.com/?t=02:53");
  await app.press("label:跳到 0:00");
  await app.press("label:查看全部 1 条回复");
  await app.waitFor("id:video-comment-content-reply-1");
  await app.press("label:跳到 01:06");
  await app.press("label:跳到 1：23");
  expect(app.accessibility("id:comment-targets")?.name).toBe("0,66,83");
  expect(app.openedUrls()).toEqual(["https://example.com/?t=02:53"]);
});

test("点击第二条回复预览，进入所属评论的楼层", async () => {
  const root = PAGE.items[0];
  const reply = { ...root.replies[0], id: "reply-2", content: "第二条回复" };
  const comment = { ...root, content: "楼主原文", replies: [...root.replies, reply], replyCount: 2 };
  const app = await openComments({ ...PAGE, items: [comment] });
  await app.press("id:video-comment-reply-preview-reply-2");
  await app.waitFor("id:video-comment-content-reply-2");
  expect(app.shows("text:楼主原文")).toBe(true);
  expect(app.shows("id:video-comment-content-reply-1")).toBe(true);
  await app.press("label:返回评论");
  await app.waitFor("id:video-comment-reply-preview-reply-2");
});

test("回复预览可用键盘聚焦并打开楼层", async () => {
  const root = PAGE.items[0];
  const reply = { ...root.replies[0], content: "回复正文" };
  const app = await openComments({ ...PAGE, items: [{ ...root, content: "楼主原文", replies: [reply] }] });
  await app.waitFor("role:button[回复用户：回复正文]");
  await app.keyboard.press("tab");
  await app.keyboard.press("tab");
  await app.keyboard.press("enter");
  await app.waitFor("id:video-comment-content-reply-1");
});

test("没有预览时点击查看全部回复行右侧的空白也能进入楼层", async () => {
  const comment = { ...PAGE.items[0], replies: [] };
  const app = await openComments({ ...PAGE, items: [comment] });
  const action = "role:button[查看全部 1 条回复]";
  await app.waitFor(action);
  const row = app.layout(action)!;
  const content = app.layout("id:video-comment-content-comment-1")!;
  expect(row.width).toBeGreaterThanOrEqual(content.width - 2);
  await app.press(action, { position: { x: row.width - 6, y: row.height / 2 } });
  await app.waitFor("id:video-reply-list");
});

test("进入楼层后显示完整楼主原文，并可返回评论", async () => {
  const comment = PAGE.items[0];
  const replies = Array.from({ length: 12 }, (_, index) => ({
    ...comment.replies[0], id: `reply-${index}`, authorId: String(index + 1), author: comment.author,
  }));
  const content = [
    ...Array.from({ length: 11 }, (_, index) => `第 ${index + 1} 行楼主原文`),
    "最后一行【00:12】",
  ].join("\n");
  const parent = { ...comment, content, authorId: "1", replies, replyCount: replies.length };
  const app = await openComments({ ...PAGE, items: [parent] });
  await app.waitFor("id:video-comment-content-comment-1");
  await app.press("label:查看全部 12 条回复");
  await app.waitFor("label:返回评论");
  await app.waitFor("id:video-comment-content-reply-0");
  expect(app.texts().filter((text) => text === "楼主")).toHaveLength(2);
  expect(app.layout("id:video-comment-parent-content")?.height).toBeGreaterThan(120);
  expect(app.layout("id:video-comment-parent-content")?.clipped).toBe(false);
  await app.press("label:跳到 00:12");
  expect(app.accessibility("id:comment-targets")?.name).toBe("12");
  const back = app.layout("label:返回评论");
  await app.scroll("id:video-reply-list", 160);
  expect(app.layout("id:video-comment-parent-content")?.clipped).toBe(true);
  expect(app.layout("label:返回评论")).toEqual(back);
  await app.press("label:返回评论");
  await app.waitFor("id:video-comment-content-comment-1");
});

test("回复加载失败和重试后为空时仍可阅读楼主原文", async () => {
  let attempts = 0;
  const app = await openComments(PAGE, async () => {
    if (++attempts === 1) throw new Error("网络暂不可用");
    return { ...PAGE, items: [], total: 0 };
  });
  await app.press("label:查看全部 1 条回复");
  await app.waitFor("回复加载失败");
  expect(app.shows("id:video-comment-parent-content")).toBe(true);
  await app.press("重试");
  await app.waitFor("暂时没有回复");
  expect(app.shows("id:video-comment-parent-content")).toBe(true);
});
