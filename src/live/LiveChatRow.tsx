import { colorScheme, Text, token, View } from "nsh";
import { isMobile } from "../shell/device";
import { resolveDanmakuListUserColor } from "../shared/danmakuColor";
import { Button, Icon, Menu, MenuItem, type IconName } from "../ui";
import { DanmakuRichText } from "./danmakuContent";
import type { LiveChatMessage } from "./types";

const CHAT_FONT_SIZE = 14;

function ChatAction(props: {
  label: string;
  accessibleName?: string;
  icon: IconName;
  destructive?: boolean;
  disabled?: boolean;
  testID?: string;
  onSelect?: () => void;
}) {
  return (
    <MenuItem
      class={`${isMobile ? "min-h-12" : "h-7"} flex-row items-center gap-1 rounded-[9.6px] border border-transparent pl-1.5 pr-2.5 hover:bg-muted focus:bg-muted disabled:opacity-50`}
      accessibilityLabel={props.accessibleName ?? props.label}
      disabled={props.disabled}
      destructive={props.destructive}
      testID={props.testID}
      onSelect={props.onSelect}
    >
      <Icon name={props.icon} size={14} tone={props.destructive ? "destructive" : "popover"} />
      <Text
        class={`text-[12.8px] font-medium leading-[18.3px] ${props.destructive ? "text-destructive" : "text-popover-foreground"}`}
      >
        {props.label}
      </Text>
    </MenuItem>
  );
}

export function LiveChatRow(props: {
  message: LiveChatMessage;
  open: boolean;
  canBlock: boolean;
  canFavorite: boolean;
  canRepeat: boolean;
  repeatAccessibleName: string;
  onOpenChange: (open: boolean) => void;
  onCopy: () => void;
  onFavorite: () => void;
  onRepeat: () => void;
  onBlock: () => void;
}) {
  const user = () => props.message.userName || "匿名";
  const userColor = () =>
    resolveDanmakuListUserColor(props.message.color, colorScheme() === "dark" ? "dark" : "light");
  const userColorStyle = () => {
    const color = userColor();
    return color ? { color } : undefined;
  };
  return (
    <Menu
      open={props.open}
      onOpenChange={({ open }) => props.onOpenChange(open)}
      placement="left"
      align="start"
      offset={5}
      presentation={isMobile ? "sheet" : "popover"}
      grabber={isMobile}
      popupClass={isMobile ? "rounded-t-2xl pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]" : "w-40 rounded-xl border border-border bg-popover p-1"}
      trigger={
        <Button
          variant="card"
          testID={`live-chat-row:${props.message.id}`}
          accessibilityLabel={props.message.isSelf ? "选择我发送的弹幕" : `选择 ${user()} 的弹幕`}
          accessibilityHint={props.message.text}
          class={`w-full items-start rounded-md border ${props.message.isSelf ? "border-primary/60" : "border-transparent"} px-1.5 py-1 outline-none hover:bg-muted/50 active:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted`}
        >
          <Text class="w-full text-sm text-foreground">
            <Text class="text-primary" style={userColorStyle()}>
              {user()}：
            </Text>
            <View style={{ width: 6, height: 0 }} />
            <DanmakuRichText
              message={props.message}
              fontSize={CHAT_FONT_SIZE}
              fallbackColor={token("muted-foreground")}
              testIDPrefix={`live-chat-image:${props.message.id}`}
            />
          </Text>
        </Button>
      }
    >
      <View testID="live-chat-actions" accessibilityLabel={`${user()} 的弹幕操作`} class="gap-1">
        <ChatAction label="复制" icon="copy" onSelect={props.onCopy} />
        <ChatAction
          label="收藏"
          icon="star"
          accessibleName={props.canFavorite ? "收藏弹幕" : "当前消息不能收藏"}
          testID="live-chat-favorite"
          disabled={!props.canFavorite}
          onSelect={props.onFavorite}
        />
        <ChatAction
          label="+1"
          icon="message-square-plus"
          accessibleName={props.repeatAccessibleName}
          testID="live-chat-repeat"
          disabled={!props.canRepeat}
          onSelect={props.canRepeat ? props.onRepeat : undefined}
        />
        <ChatAction
          label="屏蔽"
          icon="ban"
          testID="live-chat-block-user"
          destructive
          accessibleName={props.canBlock ? `屏蔽 ${user()}` : `不能屏蔽 ${user()}`}
          disabled={!props.canBlock}
          onSelect={props.onBlock}
        />
      </View>
    </Menu>
  );
}
