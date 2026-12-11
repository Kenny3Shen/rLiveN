import { computed, openUrl, Scroll, Text, View, resource, signal } from "nsh";
import { Video as NativeVideo, type VideoArticleBlock } from "rlive-native";
import type { TextViewBlock, TextViewInline } from "nsh/base";
import { Button, EmptyState, IconButton, LoadingIndicator } from "../ui";
import { ReadingDocument } from "../ui/ReadingDocument";
import { VideoComments } from "./VideoComments";
import { videoCover, videoErrorText } from "./VideoCatalog";
import { videoPageUrl } from "./routes";

function articleBlock(block: VideoArticleBlock): TextViewBlock {
  const plain = (text: string): TextViewInline => ({ type: "text", text });
  const content: TextViewInline[] = block.inlines.length ? block.inlines.map((part) => {
    let node = plain(part.text);
    if (part.bold) node = { type: "strong", content: [node] };
    if (part.italic) node = { type: "emphasis", content: [node] };
    if (part.kind === "link" && part.url?.startsWith("https://")) node = { type: "link", url: part.url, content: [node] };
    return node;
  }) : [plain(block.text)];
  switch (block.kind) {
    case "heading": return { type: "heading", level: block.level <= 1 ? 1 : block.level === 2 ? 2 : 3, content };
    case "quote": return { type: "blockquote", children: [{ type: "paragraph", content }] };
    case "code": return { type: "codeBlock", code: block.text, language: block.language ?? undefined };
    case "list": return { type: "list", ordered: block.ordered, items: block.items.map((text) => ({ children: [{ type: "paragraph", content: [plain(text)] }] })) };
    case "image": {
      const src = videoCover(block.url);
      return { type: "paragraph", content: src ? [{ type: "image", src, alt: block.alt ?? "文章配图" }] : content };
    }
    case "link": return { type: "paragraph", content: block.url.startsWith("https://") ? [{ type: "link", url: block.url, content }] : content };
    default: return { type: "paragraph", content };
  }
}

export function VideoArticlePage(props: { id: string; onBack: () => void }) {
  const commentsOpen = signal(true);
  const article = resource(() => NativeVideo.detail("acfun-article", props.id));
  const document = computed(() => ({ blocks: (article()?.articleBlocks ?? []).map(articleBlock) }));
  return (
    <View class="min-h-0 flex-1">
      <View class="shrink-0 flex-row items-center gap-3 border-b border-border-subtle px-5 py-2">
        <IconButton icon="arrow-left" label="返回" onPress={props.onBack} />
        <Text class="min-w-0 flex-1 truncate text-base font-semibold text-foreground" role="header">{article()?.title || "AcFun 文章"}</Text>
        <Button label={commentsOpen() ? "收起评论" : "查看评论"} size="sm" variant="ghost" onPress={() => commentsOpen.update((open) => !open)} />
        <IconButton icon="external-link" label="在浏览器中打开文章" onPress={() => void openUrl(videoPageUrl("acfun-article", props.id)).catch(() => {})} />
      </View>
      <If when={article.loading()}><View class="flex-1 items-center justify-center"><LoadingIndicator label="正在加载文章" /></View></If>
      <If when={article.state() === "errored"}>
        <EmptyState title="文章加载失败" description={videoErrorText(article.error(), "请稍后重试。")} action={<Button label="重试" onPress={() => void article.refetch()} />} />
      </If>
      <If when={article.state() === "ready" ? article() : null}>
        {(data) => (
          <View class="min-h-0 flex-1 flex-row">
            <Scroll class="min-w-0 flex-1" contentClass="gap-4 p-5">
              <View class="mx-auto w-full max-w-3xl gap-4">
                <Text class="text-xl font-semibold text-foreground" role="header">{data().title}</Text>
                <Text class="text-sm text-muted-foreground">{data().author}</Text>
                <If when={document().blocks.length} else={<Text class="text-sm text-foreground">{data().description || "没有可显示的文章正文。"}</Text>}>
                  <ReadingDocument document={document()} />
                </If>
              </View>
            </Scroll>
            <If when={commentsOpen()}>
              <View class="w-80 shrink-0 border-l border-border-subtle xl:w-[340px]"><VideoComments kind="acfun-article" id={props.id} /></View>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}
