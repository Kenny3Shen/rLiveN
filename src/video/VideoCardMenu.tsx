import { Clipboard, openUrl, Text, type JSX } from "nsh";
import type { VideoCard } from "rlive-native";
import { isMobile } from "../shell/device";
import { ContextMenu, Icon, MenuItem, MenuSeparator, useFeedback } from "../ui";
import { videoPageId, videoPageUrl, workRoute, type VideoRoute } from "./routes";

export function createVideoCardActions() {
  const notify = useFeedback("video-card-action");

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

  return { copy, openBrowser };
}

type CardMenuProps = {
  item: () => VideoCard;
  actions: ReturnType<typeof createVideoCardActions>;
  onAuthor?: (route: VideoRoute) => void;
  allowAuthor?: () => boolean;
};

export function VideoCardMenu(props: CardMenuProps & { trigger: JSX.Element }) {
  return (
    <ContextMenu
      trigger={props.trigger}
      presentation={isMobile ? "sheet" : "popover"}
      grabber={isMobile}
      grabberAccessibilityLabel="卡片操作"
      popupClass={isMobile ? "rounded-b-none pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]" : undefined}
    >
      <CardMenuItems item={props.item} actions={props.actions} onAuthor={props.onAuthor} />
    </ContextMenu>
  );
}

function CardMenuItems(props: CardMenuProps) {
  const route = () => workRoute(props.item().kind, props.item().id);
  const noun = () => route()?.kind === "acfun-article" ? "文章" : "视频";
  const currentUrl = () => { const value = route(); return value ? videoPageUrl(value.kind, value.id) : ""; };
  const currentNumber = () => { const value = route(); return value ? videoPageId(value.kind, value.id) : ""; };
  const authorId = () => route()?.kind === "ugc" && (props.allowAuthor?.() ?? true) ? props.item().authorId?.trim() : undefined;
  return (
    <>
      <MenuItem onSelect={() => void props.actions.copy(noun() + "链接", currentUrl())}>
        <Icon name="link-2" size={16} tone="popover" />
        <Text class="text-popover-foreground">复制{noun()}链接</Text>
      </MenuItem>
      <MenuItem onSelect={() => void props.actions.copy(noun() + "编号", currentNumber())}>
        <Icon name="hash" size={16} tone="popover" />
        <Text class="text-popover-foreground">复制{noun()}编号</Text>
      </MenuItem>
      <If when={() => props.item().title.trim()}>
        <MenuItem onSelect={() => void props.actions.copy("标题", props.item().title.trim())}>
          <Icon name="copy" size={16} tone="popover" />
          <Text class="text-popover-foreground">复制标题</Text>
        </MenuItem>
      </If>
      <MenuSeparator />
      <If when={() => Boolean(props.onAuthor && authorId())}>
        {() => (
          <MenuItem onSelect={() => { const mid = authorId(); if (mid) props.onAuthor?.({ kind: "author", id: mid, title: props.item().author || mid }); }}>
            <Icon name="user-round" size={16} tone="popover" />
            <Text class="text-popover-foreground">查看作者投稿</Text>
          </MenuItem>
        )}
      </If>
      <MenuItem onSelect={() => void props.actions.openBrowser(currentUrl())}>
        <Icon name="external-link" size={16} tone="popover" />
        <Text class="text-popover-foreground">在浏览器中打开</Text>
      </MenuItem>
    </>
  );
}
