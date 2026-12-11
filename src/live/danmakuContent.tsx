import { cleanup, effect, Image, signal, Text, View } from "nsh";
import { ImageCache } from "rlive-native";
import type { LiveChatMessage } from "./types";

/** 协议图片表情以聊天字号的 1.35 倍渲染。 */
export const DANMAKU_IMAGE_SCALE = 1.35;
/** 单个图片表情周围的内联呼吸空间总量，DIP。 */
export const DANMAKU_IMAGE_HORIZONTAL_GAP = 2;
/** URL 被拒绝或请求失败的表情的替代显示。 */
export const DANMAKU_IMAGE_FALLBACK_TEXT = "[表情]";

const MAX_PENDING_DANMAKU_IMAGES = 64;
const pendingImages = new Map<string, Promise<string | null>>();

type LiveChatSpanLike = NonNullable<LiveChatMessage["spans"]>[number];

export type DanmakuContentPart =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly url: string };

function appendTextPart(parts: DanmakuContentPart[], text: string): void {
  if (!text) return;
  const last = parts.at(-1);
  if (last?.type === "text") {
    parts[parts.length - 1] = { type: "text", text: last.text + text };
    return;
  }
  parts.push({ type: "text", text });
}

/**
 * 把桥接层的 `spans` 规范化为可直接渲染的文本/图片片段。
 *
 * 桥接字段可能省略或为 null。只有存在图片且每个片段恰好有文本或图片之一时
 * 才走富文本路径；否则返回 null，让调用方继续按 `message.text` 原样显示。
 */
export function danmakuContentParts(
  message: LiveChatMessage,
): readonly DanmakuContentPart[] | null {
  const spans = message.spans;
  if (!Array.isArray(spans) || spans.length === 0) return null;

  const parts: DanmakuContentPart[] = [];
  let imageCount = 0;
  for (const value of spans) {
    if (!value || typeof value !== "object") return null;
    const span = value as LiveChatSpanLike;
    const imageUrl =
      typeof span.imageUrl === "string" && span.imageUrl.trim() ? span.imageUrl : null;
    const hasText = typeof span.text === "string" && span.text.length > 0;
    const hasImage = imageUrl !== null;
    if (hasText && hasImage) return null;
    if (hasText) {
      appendTextPart(parts, span.text!);
      continue;
    }
    if (hasImage) {
      parts.push({ type: "image", url: imageUrl });
      imageCount += 1;
      continue;
    }
    // 空的文字片段可以安全跳过；没有可识别文本或图片才退回原始文本。
    if (typeof span.text === "string") continue;
    return null;
  }
  return imageCount > 0 ? parts : null;
}

function loadDanmakuImage(url: string): Promise<string | null> {
  const pending = pendingImages.get(url);
  if (pending) return pending;

  let request: Promise<string | null>;
  request = Promise.resolve()
    .then(() => ImageCache.source(url))
    .then(
      (value) => {
        if (pendingImages.get(url) === request) pendingImages.delete(url);
        return value?.trim() ? value : null;
      },
      () => {
        if (pendingImages.get(url) === request) pendingImages.delete(url);
        return null;
      },
    );
  if (pendingImages.size < MAX_PENDING_DANMAKU_IMAGES) pendingImages.set(url, request);
  return request;
}

/** 固定尺寸的内联图片槽；加载中或失败时在原位显示可读替代文本。 */
export function DanmakuImageAttachment(props: {
  url: string;
  size: number;
  fallbackColor?: string;
  fallbackTextShadow?: string;
  testID?: string;
}) {
  const source = signal<string | null | undefined>(undefined);
  let disposed = false;
  let sequence = 0;
  const slotWidth = () => props.size + DANMAKU_IMAGE_HORIZONTAL_GAP;

  cleanup(() => {
    disposed = true;
    sequence++;
  });

  effect(() => {
    const url = props.url;
    const request = ++sequence;
    source.set(undefined);
    void loadDanmakuImage(url).then((value) => {
      if (disposed || request !== sequence) return;
      source.set(value);
    });
  });

  return (
    <View
      testID={props.testID}
      accessible={false}
      accessibilityElementsHidden
      style={{
        width: slotWidth(),
        height: props.size,
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        verticalAlign: "middle",
      }}
    >
      <If
        when={source()}
        else={
          <Text
            accessible={false}
            accessibilityElementsHidden
            adjustsFontSizeToFit
            minimumFontScale={0.35}
            style={{
              width: slotWidth(),
              color: props.fallbackColor,
              textShadow: props.fallbackTextShadow,
              fontSize: Math.max(8, props.size * 0.45),
              lineHeight: props.size,
              numberOfLines: 1,
              textAlign: "center",
              textOverflow: "clip",
            }}
          >
            {DANMAKU_IMAGE_FALLBACK_TEXT}
          </Text>
        }
      >
        {(value) => (
          <Image
            src={value()}
            accessible={false}
            accessibilityElementsHidden
            fadeDuration={0}
            style={{ width: props.size, height: props.size, objectFit: "contain" }}
            onError={() => source.set(null)}
          />
        )}
      </If>
    </View>
  );
}

/** 右栏的单行富文本；没有图片片段时原样返回 `message.text`。 */
export function DanmakuRichText(props: {
  message: LiveChatMessage;
  fontSize: number;
  fallbackColor?: string;
  testIDPrefix?: string;
}) {
  return (
    <If when={danmakuContentParts(props.message)} else={<Text>{props.message.text}</Text>}>
      {(parts) => (
        <Each of={parts()}>
          {(part, index) => {
            const value = part();
            return value.type === "text" ? (
              <Text>{value.text}</Text>
            ) : (
              <DanmakuImageAttachment
                url={value.url}
                size={props.fontSize * DANMAKU_IMAGE_SCALE}
                fallbackColor={props.fallbackColor}
                testID={props.testIDPrefix ? `${props.testIDPrefix}:${index()}` : undefined}
              />
            );
          }}
        </Each>
      )}
    </If>
  );
}
