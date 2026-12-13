import { expect, open, test } from "nsh/test";

const PAGE = {
  items: [{
    id: "comment-1",
    author: "评论用户",
    content: "查看 http://main.example/page，链接后有标点。",
    createdAt: 0,
    likeCount: 0,
    isUploader: false,
    pictures: [],
    replies: [{
      id: "reply-1",
      author: "回复用户",
      content: "https://reply.example/thread.",
      createdAt: 0,
      likeCount: 0,
      isUploader: false,
      pictures: [],
      replies: [],
      replyCount: 0,
    }],
    replyCount: 1,
  }],
  hasMore: false,
  total: 1,
  nextPage: null,
};

test("评论正文与回复预览中的 HTTP(S) 链接可点击打开", async () => {
  const app = await open("./VideoComments.test-entry.tsx", {
    platform: "windows",
    width: 1000,
    height: 700,
    modules: {
      "rlive-native": {
        "Video.comments": async () => PAGE,
        "Video.commentReplies": async () => ({ ...PAGE, items: PAGE.items[0].replies }),
      },
    },
  });

  await app.waitFor("id:video-comment-content-comment-1");
  await app.press("role:link[http://main.example/page]");
  await app.press("role:link[https://reply.example/thread]");
  await app.press("label:查看全部 1 条回复");
  await app.waitFor("id:video-comment-content-reply-1");
  await app.press("role:link[https://reply.example/thread]");
  await app.press("role:link[http://main.example/page]");
  expect(app.openedUrls()).toEqual([
    "http://main.example/page",
    "https://reply.example/thread",
    "https://reply.example/thread",
    "http://main.example/page",
  ]);
});
