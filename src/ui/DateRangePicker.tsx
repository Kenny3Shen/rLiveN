import { reduceMotion, Scroll, split, Text, View } from "nsh";
import { Calendar, DatePicker, type CalendarEntry, type DatePickerProps } from "nsh/base";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import { Sheet } from "./Sheet";
import { colorMotion } from "./motion";
import { anchoredMotion } from "./overlayMotion";
import { isMobile } from "../shell/device";

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
const datePickerMotion = anchoredMotion("bottom", "end");
const dateItemClass = `group flex-1 items-center justify-center rounded-lg hover:bg-muted active:bg-muted/80 selected:bg-selection data-range-preview-middle:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-40 ${colorMotion}`;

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
      return <Text maxFontSizeMultiplier={isMobile ? 1.5 : undefined} class="text-sm tabular-nums text-popover-foreground">{entry.year}年</Text>;
    case "day":
      return (
        <Text
          testID={`date-day:${entry.date}`}
          class="text-sm tabular-nums text-popover-foreground group-data-outside:text-muted-foreground group-selected:font-semibold group-selected:text-selection-foreground"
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
  if (isMobile) {
    return (
      <>
        <Button
          testID={own.testID}
          size="touch"
          variant="secondary"
          accessibilityLabel={`${own.label}：${own.title}`}
          accessibilityState={{ expanded: !!native.open }}
          class={`max-w-full grow gap-1.5 bg-background px-2.5 ${own.active ? "border-primary/45" : "border-input"}`}
          onPress={() => native.onOpenChange?.({ open: true, reason: "triggerPress" })}
        >
          <Icon name="calendar-days" size={16} tone={own.active ? "primary" : "muted"} />
          <Text class={`min-w-0 shrink text-center text-sm tabular-nums ${own.active ? "text-primary" : "text-foreground"}`}>{own.title}</Text>
        </Button>
        <Sheet
          open={native.open}
          onOpenChange={native.onOpenChange}
          accessibilityLabel={own.label}
          popupClass="h-[90%] max-h-[720px] rounded-t-2xl pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
          closeOnSwipe
          grabber
          grabberAccessibilityLabel="下滑关闭日期筛选"
        >
          <View class="shrink-0 flex-row items-center justify-between border-b border-border-subtle pl-4 pr-2">
            <Text role="header" class="text-lg font-semibold text-foreground">{own.label}</Text>
            <IconButton label="关闭日期筛选" icon="x" size="touchIcon" onPress={() => native.onOpenChange?.({ open: false, reason: "cancel" })} />
          </View>
          <Scroll class="min-h-0 flex-1" contentClass="items-center py-2" accessibilityLabel="日期选择">
            <View class="w-full max-w-lg gap-2 px-2">
              {native.header}
              <Calendar
                range
                firstDayOfWeek={1}
                previousAccessibilityLabel="上一月"
                nextAccessibilityLabel="下一月"
                value={native.value}
                defaultMonth={native.defaultMonth}
                disabledMatcher={native.disabledMatcher}
                onChange={native.onChange}
                class="w-full"
                headerClass="flex-row items-center justify-between"
                rowClass="w-full flex-row"
                itemClass={`${dateItemClass} h-12`}
                renderItem={renderDate}
              />
            </View>
          </Scroll>
        </Sheet>
      </>
    );
  }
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
      itemClass={`${dateItemClass} h-8 min-w-8`}
      renderItem={renderDate}
      trigger={
        <View
          testID={own.testID}
          class={`h-7 shrink-0 flex-row items-center gap-1.5 rounded-lg border px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring ${own.active ? "border-primary/45" : "border-input"} ${native.open ? "bg-muted" : "bg-background"} ${colorMotion}`}
        >
          <Icon name="calendar-days" size={14} tone={own.active ? "primary" : "muted"} />
          <Text class={own.active ? "text-sm text-primary" : "text-sm text-foreground"}>{own.title}</Text>
        </View>
      }
    />
  );
}
