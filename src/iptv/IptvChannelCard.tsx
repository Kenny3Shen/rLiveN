import { computed, Text, View } from "nsh";
import { Button, Icon } from "../ui";
import { colorMotion } from "../ui/motion";
import {
  iptvCheckIdentity,
  type IptvAvailabilityState,
} from "../features/iptv/availability";
import type { IptvChannel } from "./types";
import type { IptvFavoriteRowState } from "./iptvFavoritesSession";
import { IptvChannelLogo } from "./IptvChannelLogo";
import { iptvPlaybackSupport, protocolLabel } from "./playback";

function formatLatency(latencyMs: number | null): string {
  if (latencyMs === null || !Number.isFinite(latencyMs) || latencyMs <= 0) return "网络可达";
  if (latencyMs < 1_000) return `网络可达 ${Math.max(1, Math.round(latencyMs))} ms`;
  return `网络可达 ${(latencyMs / 1_000).toFixed(1)} s`;
}

function availabilityText(state: IptvAvailabilityState | undefined): string {
  if (!state) return "未检测";
  if (state.status === "checking") return "检测中";
  if (state.status === "available") return formatLatency(state.latencyMs);
  return state.message ? `不可用：${state.message}` : "不可用";
}

function availabilityClass(state: IptvAvailabilityState | undefined): string {
  if (!state || state.status === "checking") return "text-muted-foreground";
  return state.status === "available" ? "text-primary" : "text-destructive";
}

export function IptvChannelCard(props: {
  channel: () => IptvChannel;
  availability: () => ReadonlyMap<string, IptvAvailabilityState>;
  onOpen: (channel: IptvChannel) => void;
  favoriteState?: (channel: IptvChannel) => IptvFavoriteRowState | null;
  onToggleFavorite?: (channel: IptvChannel) => void;
}) {
  const identity = computed(() => iptvCheckIdentity(props.channel()));
  const support = computed(() => iptvPlaybackSupport(props.channel()));
  const availabilityState = computed(() => props.availability().get(identity()));
  const name = () => props.channel().name || "未命名频道";
  const group = () => props.channel().group || "未分组";
  const favorite = () => props.favoriteState?.(props.channel()) ?? null;
  const accessibilityLabel = () => {
    const state = availabilityState();
    return [
      "打开频道",
      name(),
      group(),
      protocolLabel(props.channel().protocol),
      support().playable ? "可原生播放" : "暂不支持",
      availabilityText(state),
    ].join("，");
  };

  return (
    <View
      testID={`iptv-channel-card-${props.channel().id}`}
      class={`relative h-[68px] min-w-0 flex-row items-center overflow-hidden rounded-[16.8px] bg-card ring-1 ring-border-subtle ${colorMotion} hover:bg-card-elevated`}
    >
      <Button
        variant="card"
        accessibilityLabel={accessibilityLabel()}
        testID={`iptv-channel-${props.channel().id}`}
        class="absolute inset-0 rounded-[16.8px] p-0 active:bg-muted"
        onPress={() => props.onOpen(props.channel())}
      />

      <View class="h-full min-w-0 flex-1 flex-row items-center gap-2.5 px-3 pointer-events-none">
        <IptvChannelLogo
          url={() => props.channel().logo}
          class="size-10 shrink-0 items-center justify-center overflow-hidden rounded-(--radius) bg-muted"
          iconSize={20}
          imageClass="size-full object-contain p-1"
        />

        <View class="min-w-0 flex-1 gap-0.5">
          <View class="flex-row items-center gap-2">
            <Text class="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
              {name()}
            </Text>
          </View>
          <View class="min-w-0 flex-row items-center gap-2">
            <Text class="min-w-0 shrink truncate text-xs text-muted-foreground">{group()}</Text>
            <Text class={`min-w-0 shrink truncate text-xs ${availabilityClass(availabilityState())}`}>
              {availabilityText(availabilityState())}
            </Text>
            <If when={!support().playable}>
              <Text class="shrink-0 text-xs text-muted-foreground">暂不支持</Text>
            </If>
          </View>
        </View>
        <Text class="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
          {protocolLabel(props.channel().protocol)}
        </Text>
      </View>

      <If when={favorite()}>
        {(state) => (
          <Button
            variant="ghost"
            size="iconSm"
            selected={state().favorite}
            loading={state().pending}
            disabled={state().disabled}
            accessibilityLabel={state().favorite ? `取消关注 ${name()}` : `关注 ${name()}`}
            accessibilityHint={state().hint}
            testID={`iptv-favorite-toggle-${props.channel().id}`}
            class="relative mr-2"
            onPress={() => props.onToggleFavorite?.(props.channel())}
          >
            <Icon name={state().favorite ? "heart-filled" : "follow"} size={16} tone={state().favorite ? "primary" : "muted"} />
          </Button>
        )}
      </If>
    </View>
  );
}
