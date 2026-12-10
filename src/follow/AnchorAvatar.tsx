import { cleanup, effect, Image, signal, Text, View } from "nsh";
import { ImageCache } from "rlive-native";

/**
 * 主播头像。关注页与直播间顶部共用同一套缓存与首字回退。
 *
 * `face`、`name` 使用访问器，列表回收或切换房间时会跟随数据更新。
 */
export function AnchorAvatar(props: {
  face: () => string | null | undefined;
  name: () => string;
  siteId?: () => string;
  roomId?: () => string;
  class?: string;
  testID?: string;
  imageTestID?: string;
  accessibilityLabel?: string;
}) {
  const source = signal<string | null>(null);
  let disposed = false;
  let sequence = 0;

  cleanup(() => {
    disposed = true;
    sequence++;
  });

  effect(() => {
    const face = (props.face() ?? "").trim();
    const request = ++sequence;
    source.set(null);
    if (!face) return;
    void ImageCache.source(face).then(
      (value) => {
        if (disposed || request !== sequence) return;
        source.set(value?.trim() ? value : null);
      },
      () => {
        if (!disposed && request === sequence) source.set(null);
      },
    );
  });

  const initial = () => {
    const name = props.name().trim();
    return name ? Array.from(name)[0] : "?";
  };
  const rootTestID = () =>
    props.testID ??
    (props.siteId && props.roomId
      ? `anchor-avatar:${props.siteId()}:${props.roomId()}`
      : undefined);
  const imageTestID = () =>
    props.imageTestID ??
    (props.siteId && props.roomId
      ? `anchor-avatar-image:${props.siteId()}:${props.roomId()}`
      : undefined);

  return (
    <View
      testID={rootTestID()}
      accessible={props.accessibilityLabel ? true : undefined}
      accessibilityLabel={props.accessibilityLabel}
      class={`relative shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted ${props.class ?? "size-11"}`}
    >
      <If when={source()} else={<Text class="text-sm font-medium text-muted-foreground">{initial()}</Text>}>
        {(value) => (
          <Image
            testID={imageTestID()}
            src={value()}
            accessible={false}
            accessibilityElementsHidden
            class="size-full object-cover"
            onError={() => source.set(null)}
          />
        )}
      </If>
      <View accessible={false} class="absolute inset-0 rounded-full border border-border/80" />
    </View>
  );
}
