import { fontScale, Keyboard, resource, safeArea, Scroll, signal, Text, View, windowSize } from "nsh";
import { Video, type VideoSearchFilters } from "rlive-native";
import { Button, ChipTab, ChipTabs, Icon, Radio, RadioGroup, Select, Sheet } from "../ui";
import { isMobile } from "../shell/device";

export const videoSearchOrders = [
  { value: "", label: "综合排序" },
  { value: "click", label: "最多点击" },
  { value: "pubdate", label: "最新发布" },
  { value: "dm", label: "最多弹幕" },
  { value: "stow", label: "最多收藏" },
  { value: "scores", label: "评论最多" },
];

const durations = [
  { value: "0", title: "全部时长" },
  { value: "1", title: "10分钟以下" },
  { value: "2", title: "10-30分钟" },
  { value: "3", title: "30-60分钟" },
  { value: "4", title: "60分钟以上" },
];

const pubTimes = [
  { value: "", title: "全部时间" },
  { value: "day", title: "今天" },
  { value: "week", title: "最近一周" },
  { value: "halfYear", title: "最近半年" },
];

type FilterProps = {
  filters: VideoSearchFilters;
  onChange: (filters: VideoSearchFilters) => void;
};

export function VideoSearchFilterButton(props: FilterProps) {
  const open = signal(false);
  const count = () => [props.filters.order, props.filters.duration, props.filters.zone, props.filters.pubTime].filter(Boolean).length;
  return (
    <View class="relative shrink-0">
      <Button
        size="compact"
        variant={open() || count() ? "ghost" : "secondary"}
        selected={open() || count() > 0}
        class="w-14 gap-1 rounded-(--radius) px-1"
        testID="video-search-filter-toggle"
        accessibilityLabel={count() ? `视频筛选，已选 ${count()} 项` : "视频筛选"}
        accessibilityState={{ expanded: open() }}
        onPress={() => { Keyboard.dismiss(); open.set(true); }}
      >
        <Icon name="list-filter" size={18} tone={open() || count() ? "selection-foreground" : "foreground"} />
        <If when={count() > 0}>
          <Text class="text-sm font-medium text-selection-foreground" maxFontSizeMultiplier={1.25}>{count()}</Text>
        </If>
      </Button>
      <Sheet
        class="absolute"
        open={open()}
        onOpenChange={({ open: next }) => open.set(next)}
        accessibilityLabel="视频筛选"
        closeOnSwipe
        grabber
        grabberAccessibilityLabel="调整筛选面板高度"
        popupClass="rounded-t-2xl pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
      >
        <View class="shrink-0 flex-row items-center border-b border-border-subtle pl-4 pr-2">
          <Text role="header" class="min-w-0 flex-1 truncate text-lg font-semibold text-foreground">视频筛选</Text>
          <Button label="完成" size="touch" variant="ghost" testID="video-search-filter-done" onPress={() => open.set(false)} />
        </View>
        <Scroll class="min-h-0 shrink" contentClass="p-4">
          <VideoSearchFiltersBar filters={props.filters} onChange={props.onChange} />
        </Scroll>
      </Sheet>
    </View>
  );
}

function MobileSearchOrders(props: FilterProps) {
  const columns = () => {
    const width = windowSize().width - safeArea().left - safeArea().right - 32;
    const itemWidth = Math.ceil(56 * fontScale()) + 24;
    return width >= 3 * itemWidth + 16 ? "grid-cols-3" : width >= 2 * itemWidth + 8 ? "grid-cols-2" : "grid-cols-1";
  };
  return (
    <RadioGroup accessibilityLabel="排序方式" class={`grid w-full ${columns()}`}>
      <Each of={videoSearchOrders} key={(order) => order.value}>
        {(order) => (
          <Radio
            indicator={null}
            class="min-h-12 justify-center bg-muted checked:bg-selection"
            checked={props.filters.order === order().value}
            accessibilityLabel={order().label}
            onChange={() => props.onChange({ ...props.filters, order: order().value })}
          >
            <Text class="text-center text-sm font-medium text-foreground group-checked:text-selection-foreground">{order().label}</Text>
          </Radio>
        )}
      </Each>
    </RadioGroup>
  );
}

export function VideoSearchFiltersBar(props: FilterProps) {
  const allZones = { value: "0", title: "全部分区" };
  const zones = resource(async () => [
    allZones,
    ...(await Video.searchZones()).map((zone) => ({ value: zone.id, title: zone.label })),
  ], { initialValue: [allZones] });

  return (
    <View testID="video-search-filters" class={isMobile ? "shrink-0 gap-4" : "h-12 shrink-0 flex-row items-center gap-3"}>
      {isMobile ? <MobileSearchOrders filters={props.filters} onChange={props.onChange} /> : (
        <View class="h-12 min-w-0 flex-1 flex-row items-center">
          <ChipTabs label="排序方式" align="start">
            <Each of={videoSearchOrders} key={(order) => order.value}>
              {(order) => (
                <ChipTab
                  compact
                  label={order().label}
                  selected={props.filters.order === order().value}
                  onPress={() => props.onChange({ ...props.filters, order: order().value })}
                />
              )}
            </Each>
          </ChipTabs>
        </View>
      )}
      <View class={isMobile ? "shrink-0 gap-2" : "shrink-0 flex-row items-center gap-2"}>
        <Select
          class={isMobile ? "w-full" : "w-32"}
          accessibilityLabel="按时长筛选"
          items={durations}
          value={String(props.filters.duration)}
          highlighted={props.filters.duration !== 0}
          onChange={({ value }) => props.onChange({ ...props.filters, duration: Number(value) })}
        />
        <Select
          class={isMobile ? "w-full" : "w-28"}
          accessibilityLabel="按分区筛选"
          items={zones()}
          value={String(props.filters.zone)}
          highlighted={props.filters.zone !== 0}
          onChange={({ value }) => props.onChange({ ...props.filters, zone: Number(value) })}
        />
        <Select
          class={isMobile ? "w-full" : "w-28"}
          accessibilityLabel="按发布时间筛选"
          items={pubTimes}
          value={props.filters.pubTime}
          highlighted={props.filters.pubTime !== ""}
          onChange={({ value }) => props.onChange({ ...props.filters, pubTime: value ?? "" })}
        />
      </View>
    </View>
  );
}
