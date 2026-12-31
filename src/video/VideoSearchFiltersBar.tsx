import { resource, View } from "nsh";
import { Video, type VideoSearchFilters } from "rlive-native";
import { ChipTab, ChipTabs, Select } from "../ui";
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

export function VideoSearchFiltersBar(props: {
  filters: VideoSearchFilters;
  onChange: (filters: VideoSearchFilters) => void;
}) {
  const allZones = { value: "0", title: "全部分区" };
  const zones = resource(async () => [
    allZones,
    ...(await Video.searchZones()).map((zone) => ({ value: zone.id, title: zone.label })),
  ], { initialValue: [allZones] });

  return (
    <View testID="video-search-filters" class={isMobile ? "shrink-0 gap-2" : "h-12 shrink-0 flex-row items-center gap-3"}>
      <View class={`h-12 min-w-0 flex-row items-center ${isMobile ? "shrink-0" : "flex-1"}`}>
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
      <View class="shrink-0 flex-row items-center gap-2">
        <Select
          class={isMobile ? "min-w-0 flex-1" : "w-32"}
          accessibilityLabel="按时长筛选"
          items={durations}
          value={String(props.filters.duration)}
          highlighted={props.filters.duration !== 0}
          onChange={({ value }) => props.onChange({ ...props.filters, duration: Number(value) })}
        />
        <Select
          class={isMobile ? "min-w-0 flex-1" : "w-28"}
          accessibilityLabel="按分区筛选"
          items={zones()}
          value={String(props.filters.zone)}
          highlighted={props.filters.zone !== 0}
          onChange={({ value }) => props.onChange({ ...props.filters, zone: Number(value) })}
        />
        <Select
          class={isMobile ? "min-w-0 flex-1" : "w-28"}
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
