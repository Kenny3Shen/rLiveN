import { Image, linkedSignal, resource, Text, View, type ViewRef } from "nsh";
import { ImageCache } from "rlive-native";
import { createRoomSource, type RoomSource } from "../live/roomTransition";
import { Icon } from "../ui/Icon";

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
  mediaOverlay?: boolean;
  testID?: string;
  imageTestID?: string;
  accessibilityLabel?: string;
  roomTransition?: {
    siteId: () => string;
    roomId: () => string;
    onSource: (source: RoomSource) => void;
    clip?: () => ViewRef | null;
  };
}) {
  const face = () => props.face()?.trim() || undefined;
  const image = resource(face, async (url) => {
    const value = await ImageCache.source(url).catch(() => null);
    return value?.trim() ? value : null;
  });
  const source = linkedSignal(() => image.state() === "ready" ? image() : null);
  const room = props.roomTransition
    ? createRoomSource(
        "follow",
        props.roomTransition.siteId,
        props.roomTransition.roomId,
        () => source(),
        props.roomTransition.clip,
      )
    : undefined;
  if (room) props.roomTransition?.onSource(room);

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
      ref={room?.ref}
      onLayout={room?.onLayout}
      sharedElement={room?.key()}
      style={{ opacity: room?.returning() ? 0 : 1 }}
      testID={rootTestID()}
      accessible={props.accessibilityLabel ? true : undefined}
      accessibilityLabel={props.accessibilityLabel}
      class={`relative shrink-0 items-center justify-center overflow-hidden rounded-full ${props.mediaOverlay ? "" : "bg-muted"} ${props.class ?? "size-11"}`}
    >
      <If when={source()} else={
        <If when={props.mediaOverlay} else={<Text class="text-sm font-medium text-muted-foreground">{initial()}</Text>}>
          <Icon name="user-round" size={32.4} tone="media" />
        </If>
      }>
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
      <If when={!props.mediaOverlay}>
        <View accessible={false} class="absolute inset-0 rounded-full border border-border/80" />
      </If>
    </View>
  );
}
