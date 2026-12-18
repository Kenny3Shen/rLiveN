import { reduceMotion, split, Text, View } from "nsh";
import { DatePicker, type CalendarEntry, type DatePickerProps } from "nsh/base";
import { Icon } from "./Icon";
import { colorMotion } from "./motion";
import { anchoredMotion } from "./overlayMotion";
import { isMobile } from "../shell/device";

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
const datePickerMotion = anchoredMotion("bottom", "end");

function renderDate(entry: CalendarEntry) {
  switch (entry.kind) {
    case "previous":
      return <Icon name="chevron-left" size={16} tone="popover" />;
    case "next":
      return <Icon name="chevron-right" size={16} tone="popover" />;
    case "weekday":
      return <Text class="text-xs text-muted-foreground">{WEEKDAYS[entry.value]}</Text>;
    case "month":
    case "monthToggle":
      return <Text class="text-sm text-popover-foreground">{entry.month}月</Text>;
    case "year":
    case "yearToggle":
      return <Text class="text-sm tabular-nums text-popover-foreground">{entry.year}年</Text>;
    case "day":
      return (
        <Text
          testID={`date-day:${entry.date}`}
          class="text-sm tabular-nums text-popover-foreground group-data-outside:text-muted-foreground group-selected:font-semibold"
        >
          {entry.value}
        </Text>
      );
  }
}

type DateRangePickerProps = Pick<DatePickerProps,
  "value" | "open" | "onOpenChange" | "onChange" | "header" | "defaultMonth" | "disabledMatcher"
> & { label: string; title: string; active: boolean; testID?: string };

export function DateRangePicker(props: DateRangePickerProps) {
  const [own, native] = split(props, ["label", "title", "active", "testID"]);
  return (
    <DatePicker
      {...native}
      range
      firstDayOfWeek={1}
      accessibilityLabel={`${own.label}：${own.title}`}
      previousAccessibilityLabel="上一月"
      nextAccessibilityLabel="下一月"
      align="end"
      offset={4}
      margin={12}
      popupClass="w-72 gap-2 rounded-(--radius) border border-border bg-popover p-2 shadow-lg"
      popupStyle={datePickerMotion.style}
      popupStartingStyle={reduceMotion() ? undefined : datePickerMotion.startingStyle}
      popupEndingStyle={reduceMotion() ? undefined : datePickerMotion.endingStyle}
      contentClass="w-full"
      calendarClass="min-w-0 flex-1 gap-1"
      headerClass="min-w-0 flex-row items-center justify-between gap-1"
      bodyClass="w-full gap-1"
      monthClass="min-w-0 flex-1 gap-1"
      rowClass="w-full flex-row gap-1"
      itemClass={`group h-8 min-w-8 flex-1 items-center justify-center rounded-lg hover:bg-muted active:bg-muted/80 selected:bg-primary/20 data-range-preview-middle:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-40 ${colorMotion}`}
      renderItem={renderDate}
      trigger={
        <View
          testID={own.testID}
          class={`${isMobile ? "h-12" : "h-7"} shrink-0 flex-row items-center gap-1.5 rounded-lg border px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring ${own.active ? "border-primary/45" : "border-input"} ${native.open ? "bg-muted" : "bg-background"} ${colorMotion}`}
        >
          <Icon name="calendar-days" size={14} tone={own.active ? "primary" : "muted"} />
          <Text class={own.active ? "text-sm text-primary" : "text-sm text-foreground"}>{own.title}</Text>
        </View>
      }
    />
  );
}
