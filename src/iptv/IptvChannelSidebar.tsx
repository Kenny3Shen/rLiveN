import { computed, List, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { filterIptvChannels } from "../features/iptv/filterChannels";
import { Button, Icon, IconButton } from "../ui";
import { IptvChannelLogo } from "./IptvChannelLogo";
import type { IptvChannel } from "./types";

export function IptvChannelSidebar(props: {
  channels: () => readonly IptvChannel[];
  current: () => IptvChannel;
  sourceLabel: () => string;
  onSelect: (channel: IptvChannel) => void;
}) {
  const query = signal("");
  const filtered = computed(() =>
    filterIptvChannels(props.channels(), { group: "all", query: query() }),
  );
  const channelName = (channel: IptvChannel) => channel.name || "未命名频道";

  return (
    <View class="min-h-0 flex-1 flex-col gap-2 p-2 md:p-3">
      <View class="shrink-0 flex-row items-baseline justify-between gap-2 px-1">
        <Text
          class="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground"
          accessibilityLabel={`频道列表，来源 ${props.sourceLabel()}`}
        >
          频道列表（{props.sourceLabel()}）
        </Text>
        <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">{filtered().length}</Text>
      </View>

      <View
        testID="iptv-player-channel-search-frame"
        role="group"
        accessibilityLabel="频道搜索"
        class="h-8 shrink-0 flex-row items-center rounded-(--radius) border border-input bg-background px-2 focus-within:ring-2 focus-within:ring-ring"
      >
        <Icon name="search" size={16} tone="muted" />
        <Input
          testID="iptv-player-channel-search"
          value={query()}
          onChange={({ value }) => query.set(value)}
          placeholder="搜索频道或分类"
          accessibilityLabel="搜索 IPTV 频道"
          autoCorrect={false}
          class="min-w-0 flex-1 bg-transparent pl-1.5 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
        />
        <If when={query().length > 0}>
          <IconButton
            icon="x"
            label="清除频道搜索"
            size="iconXs"
            testID="iptv-player-channel-search-clear"
            onPress={() => query.set("")}
          />
        </If>
      </View>

      <If
        when={filtered().length > 0}
        else={
          <Text class="px-2 py-6 text-center text-xs text-muted-foreground">
            没有符合条件的频道
          </Text>
        }
      >
        <List
          testID="iptv-player-channel-list"
          accessibilityLabel="IPTV 频道列表"
          each={filtered()}
          keyExtractor={(channel) => `${channel.id}:${channel.url}`}
          estimatedItemSize={29}
          class="min-h-0 flex-1"
          contentClass="gap-px pb-1"
        >
          {(item) => {
            const active = () => item().url === props.current().url;
            return (
              <Button
                variant="row"
                size="compact"
                selected={active()}
                accessibilityLabel={`${active() ? "当前频道" : "打开频道"}，${channelName(item())}`}
                testID={`iptv-player-channel-${item().id}`}
                class="w-full justify-start gap-2"
                onPress={() => props.onSelect(item())}
              >
                <IptvChannelLogo
                  url={() => item().logo}
                  class="size-6 shrink-0 items-center justify-center overflow-hidden rounded bg-muted/60"
                  iconSize={14}
                  imageClass="size-full object-contain p-0.5"
                />
                <Text
                  class={`min-w-0 flex-1 truncate text-left text-[12.8px] font-medium ${active() ? "text-secondary-foreground" : "text-foreground"}`}
                >
                  {channelName(item())}
                </Text>
              </Button>
            );
          }}
        </List>
      </If>
    </View>
  );
}
