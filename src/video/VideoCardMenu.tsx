import { Clipboard, openUrl, type JSX } from "nsh";
import type { BlockedVideoAuthor, VideoCard } from "rlive-native";
import { setVideoAuthorBlocked, videoAuthorBlockPending, videoCardAuthor } from "./blockedVideoAuthors";
import { ContextMenu, ContextMenuItem, MenuSeparator, Submenu, useFeedback } from "../ui";
import { videoPageId, videoPageUrl, videoWorkKind, workRoute, type VideoRoute } from "./routes";
import { defaultFavoriteGroup, useVideoFavorites } from "./videoFavorites";

export function createVideoCardActions() {
  const notify = useFeedback("video-card-action");
  const favorites = useVideoFavorites();

  async function copy(label: string, value: string) {
    const result = await Clipboard.writeText(value).catch(() => "failed");
    if (result === "written") notify({ kind: "success", text: "已复制" + label });
    else if (result === "requested") notify({ kind: "info", text: "已请求复制" + label });
    else notify({ kind: "error", text: "复制" + label + "失败" });
  }

  async function openBrowser(url: string) {
    const result = await openUrl(url).catch(() => null);
    if (!result?.opened) notify({ kind: "error", text: "无法在浏览器中打开，请稍后重试。" });
  }

  async function blockAuthor(author: BlockedVideoAuthor) {
    if (videoAuthorBlockPending()) return;
    try {
      await setVideoAuthorBlocked(author, true);
      notify({ kind: "success", text: "已屏蔽 " + (author.name || author.authorId) });
    } catch {
      notify({ kind: "error", text: "屏蔽 UP 主失败，请重试。", retry: () => void blockAuthor(author) });
    }
  }

  return { copy, openBrowser, blockAuthor, favorites };
}

type CardMenuProps = {
  item: () => VideoCard;
  actions: ReturnType<typeof createVideoCardActions>;
  onAuthor?: (route: VideoRoute) => void;
  allowAuthor?: () => boolean;
};

export function VideoCardMenu(props: CardMenuProps & { trigger: JSX.Element }) {
  return (
    <ContextMenu trigger={props.trigger} grabberAccessibilityLabel="卡片操作">
      <CardMenuItems item={props.item} actions={props.actions} onAuthor={props.onAuthor} />
    </ContextMenu>
  );
}

function CardMenuItems(props: CardMenuProps) {
  const favorites = props.actions.favorites;
  const currentGroup = () => favorites.has(props.item()) ? favorites.groupId(props.item()) : null;
  const route = () => workRoute(props.item().kind, props.item().id);
  const noun = () => route()?.kind === "acfun-article" ? "文章" : "视频";
  const currentUrl = () => { const value = route(); return value ? videoPageUrl(value.kind, value.id) : ""; };
  const currentNumber = () => { const value = route(); return value ? videoPageId(value.kind, value.id) : ""; };
  const authorId = () => route()?.kind === "ugc" && (props.allowAuthor?.() ?? true) ? props.item().authorId?.trim() : undefined;
  function openAuthor() {
    const mid = authorId();
    if (mid) props.onAuthor?.({ kind: "author", id: mid, title: props.item().author || mid });
  }

  return (
    <>
      <ContextMenuItem icon="link-2" label={`复制${noun()}链接`} onSelect={() => void props.actions.copy(noun() + "链接", currentUrl())} />
      <ContextMenuItem icon="hash" label={`复制${noun()}编号`} onSelect={() => void props.actions.copy(noun() + "编号", currentNumber())} />
      <If when={() => props.item().title.trim()}>
        <ContextMenuItem icon="copy" label="复制标题" onSelect={() => void props.actions.copy("标题", props.item().title.trim())} />
      </If>
      <MenuSeparator />
      <If when={videoWorkKind(props.item().kind) && Boolean(props.item().id)}>
        <ContextMenuItem icon="star" label={favorites.has(props.item()) ? "取消收藏" : "收藏视频"}
          disabled={favorites.busy()} onSelect={() => favorites.toggle(props.item())} />
        <If when={favorites.groups().length > 0}>
          <Submenu
            trigger={<ContextMenuItem testID="video-favorite-choose" icon="folder-open" submenu
              label={favorites.has(props.item()) ? "移至收藏栏" : "收藏到"} disabled={favorites.busy()} />}
            back={<ContextMenuItem label="返回卡片操作" icon="arrow-left" />}
          >
            <Each of={[defaultFavoriteGroup, ...favorites.groups()]} key={(group) => group.id}>
              {(group) => (
                <ContextMenuItem label={group().name} icon={group().id ? "folder-open" : "inbox"}
                  testID={"video-favorite-target:" + (group().id || "default")}
                  checked={currentGroup() === group().id} disabled={favorites.busy() || currentGroup() === group().id}
                  onSelect={() => favorites.toggle(props.item(), group())} />
              )}
            </Each>
          </Submenu>
        </If>
      </If>
      <If when={Boolean(props.onAuthor && authorId())}>
        <ContextMenuItem icon="user-round" label="查看作者投稿" onSelect={openAuthor} />
      </If>
      <ContextMenuItem icon="external-link" label="在浏览器中打开" onSelect={() => void props.actions.openBrowser(currentUrl())} />
      <If when={videoCardAuthor(props.item())}>
        {(author) => (
          <>
            <MenuSeparator />
            <ContextMenuItem icon="ban" label="屏蔽此 UP 主" destructive disabled={videoAuthorBlockPending()}
              onSelect={() => void props.actions.blockAuthor(author())} />
          </>
        )}
      </If>
    </>
  );
}
