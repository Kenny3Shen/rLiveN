export type { SiteId } from "../siteId";

export type DanmakuKind = "chat" | "gift" | "enter" | "social" | "super_chat" | "system";

/** 随 `super_chat` 事件一起发出的可选 Bilibili Super Chat 元数据。 */
export type SuperChatInfo = {
  id?: string | null;
  price?: number | null;
  background_color?: string | null;
  background_bottom_color?: string | null;
  duration?: number | null;
};

/**
 * 直播聊天协议提供的、安全且有序的富文本片段。Bilibili 与 Twitch 用它在
 * 文本消息中嵌入图片表情。
 */
export type DanmakuContentSpan =
  | { type: "text"; text: string }
  | {
      type: "image";
      image_url: string;
      /**
       * 大表情（Bilibili 装扮表情、Twitch 第三方表情等）的协议标记。飘屏渲染不再区分，
       * 与普通内联表情同尺寸、只占一条轨道。普通内联表情为 `false` 或缺省——历史录制的
       * 伴生弹幕文件没有该字段，按小表情处理。
       */
      large?: boolean;
    };

export type DanmakuEvent = {
  kind: DanmakuKind;
  user: string;
  /** 后端匹配本地保存的账号 Cookie 之后设置。 */
  is_self?: boolean;
  content: string;
  color: string | null;
  /** 平台托管图片表情的可选有序文本/图片片段。 */
  spans?: DanmakuContentSpan[] | null;
  super_chat?: SuperChatInfo | null;
  ts: number;
};
