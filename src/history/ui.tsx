import { signal, Text, View, type JSX } from "nsh";
import { AlertDialog, Button, Input, Select } from "nsh/base";
import { Button as UiButton } from "../ui/Button";
import { DateRangePicker } from "../ui/DateRangePicker";
import { Icon, type IconName } from "../ui/Icon";
import { colorMotion, controlMotion, iconMotion } from "../ui/motion";
import { DATE_OPTIONS, historyDateFilterLabel, localIsoDay, type HistoryDateFilter } from "./historyModel";
import { isMobile } from "../shell/device";

type ButtonVariant = "primary" | "outline" | "ghost" | "danger";
type ButtonSize = "sm" | "md";

const BUTTON_SIZE: Record<ButtonSize, string> = {
  sm: isMobile ? "h-12 px-3" : "h-7 px-2.5",
  md: isMobile ? "h-12 px-3" : "h-8 px-3",
};

const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-primary hover:bg-primary/90 active:bg-primary/80 disabled:opacity-45",
  outline:
    "border border-border bg-background hover:bg-muted active:bg-muted/80 disabled:opacity-45",
  ghost: "hover:bg-muted active:bg-muted/80 disabled:opacity-45",
  danger:
    "border border-destructive/35 bg-background text-destructive hover:bg-destructive/10 active:bg-destructive/15 disabled:opacity-45",
};

function buttonTextClass(variant: ButtonVariant): string {
  if (variant === "primary") return "text-primary-foreground";
  if (variant === "danger") return "text-destructive";
  return "text-foreground";
}

export function HistoryButton(props: {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  busy?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  class?: string;
}) {
  const variant = () => props.variant ?? "outline";
  const size = () => props.size ?? "sm";
  return (
    <Button
      disabled={props.disabled}
      busy={props.busy}
      onPress={props.onPress}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      testID={props.testID}
      class={`shrink-0 flex-row items-center justify-center rounded-(--radius) font-medium ${controlMotion} focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none ${BUTTON_SIZE[size()]} ${BUTTON_VARIANT[variant()]} ${props.class ?? ""}`}
    >
      <Text class={`text-sm font-medium ${buttonTextClass(variant())}`}>{props.label}</Text>
    </Button>
  );
}

export function HistoryIconButton(props: {
  icon: IconName;
  label: string;
  onPress: () => void;
  size?: "xs" | "sm";
  disabled?: boolean;
  busy?: boolean;
  destructive?: boolean;
  testID?: string;
}) {
  const size = () => (isMobile ? "size-12" : props.size === "xs" ? "size-6" : "size-7");
  return (
    <Button
      disabled={props.disabled}
      busy={props.busy}
      onPress={props.onPress}
      accessibilityLabel={props.label}
      testID={props.testID}
      class={`${size()} shrink-0 items-center justify-center rounded-(--radius) ${iconMotion} hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45 ${
        props.destructive ? "text-destructive" : "text-muted-foreground"
      }`}
    >
      <Icon name={props.icon} size={14} tone={props.destructive ? "destructive" : "muted"} />
    </Button>
  );
}

export function HistoryInlineButton(props: {
  onPress: () => void;
  accessibilityLabel: string;
  children: JSX.Element;
  testID?: string;
}) {
  return (
    <Button
      onPress={props.onPress}
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
      class={`min-w-0 flex-row items-center gap-1.5 rounded-(--radius) px-1.5 py-0.5 ${colorMotion} hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring`}
    >
      {props.children}
    </Button>
  );
}

export function HistoryCardButton(props: {
  onPress: () => void;
  accessibilityLabel: string;
  testID?: string;
  children: JSX.Element;
}) {
  return (
    <Button
      onPress={props.onPress}
      accessibilityLabel={props.accessibilityLabel}
      testID={props.testID}
      class={`min-w-0 flex-1 flex-row items-center rounded-[1.35rem] border border-border bg-card/80 p-3 ${colorMotion} hover:bg-card active:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring`}
    >
      {props.children}
    </Button>
  );
}

export function HistorySearchField(props: { value: string; onChange: (value: string) => void }) {
  return (
    <View class={`min-w-0 flex-row items-center gap-1 rounded-(--radius) border border-input bg-background px-2 focus-within:ring-2 focus-within:ring-ring ${isMobile ? "min-h-12 w-full" : "h-8 flex-1"}`}>
      <Icon name="search" size={16} />
      <Input
        testID="history-search"
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
        onKeyPress={({ key }) => { if (key === "Escape" && props.value) props.onChange(""); }}
        placeholder="搜索标题、作者、房间或 OID"
        returnKeyType="search"
        accessibilityLabel="搜索历史记录"
        autoCorrect={false}
        class={`min-w-0 flex-1 bg-transparent text-foreground placeholder:text-muted-foreground focus-visible:outline-none ${isMobile ? "text-base" : "text-sm"}`}
      />
      <If when={props.value.length > 0}>
        <HistoryIconButton icon="x" label="清除搜索" size="xs" onPress={() => props.onChange("")} />
      </If>
    </View>
  );
}

export function HistoryDateControl(props: { value: HistoryDateFilter; onChange: (value: HistoryDateFilter) => void }) {
  const open = signal(false);
  const today = signal(localIsoDay(Date.now()));
  const rangeValue = (): [string, string] | null => {
    const filter = props.value;
    return typeof filter === "string" ? null : [filter.from, filter.to];
  };

  function select(filter: HistoryDateFilter) {
    props.onChange(filter);
    open.set(false);
  }

  return (
    <DateRangePicker
      testID="history-date-filter"
      label="按日期筛选"
      title={historyDateFilterLabel(props.value)}
      active={props.value !== "all"}
      value={rangeValue()}
      open={open()}
      onOpenChange={({ open: next }) => {
        if (next) today.set(localIsoDay(Date.now()));
        open.set(next);
      }}
      defaultMonth={today()}
      disabledMatcher={{ after: today() }}
      onChange={({ value }) => {
        if (Array.isArray(value) && value[0] && value[1]) select({ from: value[0], to: value[1] });
      }}
      header={
        <View testID="history-date-popup" class="gap-1">
          <Each of={DATE_OPTIONS} key={(item) => item.value}>
            {(item) => (
              <UiButton
                variant="row"
                size="compact"
                class="justify-start"
                label={item().title}
                selected={props.value === item().value}
                onPress={() => select(item().value)}
              />
            )}
          </Each>
          <View class="mt-1 gap-1 border-t border-border-subtle px-1 pt-2">
            <Text role="header" accessibilityLevel={2} class="text-sm font-medium text-popover-foreground">日期范围</Text>
            <Text class="text-xs text-muted-foreground">依次选择开始和结束日期</Text>
          </View>
        </View>
      }
    />
  );
}

export function HistoryFilterSelect(props: {
  label: string;
  value: string;
  items: { value: string; title: string }[];
  onChange: (value: string) => void;
  icon?: IconName;
  testID?: string;
  class?: string;
}) {
  const title = () =>
    props.items.find((item) => item.value === props.value)?.title ?? props.items[0]?.title ?? "";
  const active = () => props.value !== "all";

  return (
    <Select
      items={props.items}
      value={props.value}
      onChange={({ value }) => {
        if (value !== null) props.onChange(value);
      }}
      accessibilityLabel={props.label}
      testID={props.testID}
      offset={4}
      popupClass="min-w-44 rounded-(--radius) border border-border bg-popover p-1 shadow-lg"
      backdropClass="bg-background/45"
      itemClass="rounded-lg px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium"
      renderItem={(entry) => (
        <View testID={`${props.testID ?? "history-filter"}-option:${entry.value}`}>
          <Text class="text-sm text-popover-foreground">{entry.title}</Text>
        </View>
      )}
      trigger={
        <View
          class={`${isMobile ? "h-12" : "h-7"} flex-row items-center gap-1.5 rounded-[9.6px] border border-input bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring ${
            active() ? "border-primary/45 text-primary" : ""
          } ${props.class ?? ""}`}
        >
          <If when={props.icon !== undefined}>
            <Icon
              name={props.icon ?? "list-filter"}
              size={14}
              tone={active() ? "primary" : "muted"}
            />
          </If>
          <Text class={`min-w-0 flex-1 truncate text-sm ${active() ? "text-primary" : "text-foreground"}`}>
            {title()}
          </Text>
          <Icon name="chevron-down" size={14} tone={active() ? "primary" : "muted"} />
        </View>
      }
    />
  );
}

export async function confirmHistoryClear(props: {
  title: string;
  description: string;
}): Promise<boolean> {
  const { action } = await AlertDialog.show({
    title: props.title,
    description: props.description,
    actions: [
      { id: "cancel", label: "取消", role: "cancel" },
      { id: "clear", label: "清空", role: "destructive" },
    ],
  });
  return action === "clear";
}
