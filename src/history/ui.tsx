import { fontScale, Keyboard, signal, Text, View, type JSX, type MouseEvent } from "nsh";
import { AlertDialog, Button, Input } from "nsh/base";
import { Button as UiButton } from "../ui/Button";
import { DateRangePicker } from "../ui/DateRangePicker";
import { Icon, type IconName } from "../ui/Icon";
import { Select } from "../ui/Select";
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
      <Icon name={props.icon} size={isMobile ? 20 : 14} tone={props.destructive ? "destructive" : "muted"} />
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
      class={`flex-row items-center gap-1.5 rounded-(--radius) px-1.5 py-0.5 ${isMobile ? "min-h-12 min-w-12" : "min-w-0"} ${colorMotion} hover:bg-interactive-hover active:bg-interactive-pressed focus-visible:ring-2 focus-visible:ring-ring`}
    >
      {props.children}
    </Button>
  );
}

export function HistoryCard(props: {
  openable: boolean;
  openLabel?: string;
  openTestID?: string;
  onOpen?: () => void;
  testID?: string;
  removeLabel: string;
  removeTestID?: string;
  removing?: boolean;
  removeDisabled?: boolean;
  onRemove: () => void;
  onMouseEnter?: (event: MouseEvent) => void;
  onMouseLeave?: () => void;
  onFocusIn?: () => void;
  onFocusOut?: () => void;
  children: JSX.Element;
}) {
  return (
    <View
      testID={props.testID}
      class={`relative min-w-0 flex-1 flex-row items-center rounded-[1.35rem] border border-border bg-card/80 p-3 ${colorMotion} hover:bg-card`}
    >
      <If when={props.openable}>
        <UiButton
          variant="card"
          class="absolute inset-0 rounded-[1.35rem] p-0 active:bg-muted/70"
          testID={props.openTestID}
          accessibilityLabel={props.openLabel ?? "打开"}
          onPress={() => props.onOpen?.()}
          hitSlop={0}
          onMouseEnter={props.onMouseEnter}
          onMouseLeave={props.onMouseLeave}
          onFocusIn={props.onFocusIn}
          onFocusOut={props.onFocusOut}
        />
      </If>
      <View class="min-w-0 flex-1 flex-row items-center gap-1" style={{ pointerEvents: "box-none" }}>
        <View class="pointer-events-none min-w-0 flex-1 flex-row items-center">{props.children}</View>
        <HistoryIconButton
          icon="trash"
          label={props.removeLabel}
          destructive
          busy={props.removing}
          disabled={props.removeDisabled}
          testID={props.removeTestID}
          onPress={props.onRemove}
        />
      </View>
    </View>
  );
}

export function HistorySearchField(props: { value: string; onChange: (value: string) => void; fullWidth: boolean }) {
  return (
    <View class={`min-w-0 flex-row items-center rounded-(--radius) border border-input bg-background focus-within:ring-2 focus-within:ring-ring ${props.fullWidth ? "w-full" : "flex-1"} ${isMobile ? "min-h-12 gap-2 pl-3 pr-1" : "h-8 gap-1 px-2"}`}>
      <Icon name="search" size={isMobile ? 20 : 16} />
      <Input
        testID="history-search"
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
        onKeyPress={({ key }) => { if (key === "Escape" && props.value) props.onChange(""); }}
        placeholder={isMobile ? "搜索观看记录" : "搜索标题、作者、房间或 OID"}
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
        if (next) {
          if (isMobile) Keyboard.dismiss();
          today.set(localIsoDay(Date.now()));
        }
        open.set(next);
      }}
      defaultMonth={today()}
      disabledMatcher={{ after: today() }}
      onChange={({ value }) => {
        if (Array.isArray(value) && value[0] && value[1]) select({ from: value[0], to: value[1] });
      }}
      header={
        <View testID="history-date-popup" class={isMobile ? "flex-row flex-wrap gap-1" : "gap-1"}>
          <Each of={DATE_OPTIONS} key={(item) => item.value}>
            {(item) => (
              <UiButton
                variant="row"
                size={isMobile ? "touch" : "compact"}
                class={isMobile ? "min-w-24 grow px-2" : "justify-start"}
                label={item().title}
                selected={props.value === item().value}
                onPress={() => select(item().value)}
              />
            )}
          </Each>
          <View class="mt-1 w-full gap-1 border-t border-border-subtle px-1 pt-2">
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
      class={props.class}
      items={props.items}
      value={props.value}
      onOpenChange={({ open }) => { if (isMobile && open) Keyboard.dismiss(); }}
      onChange={({ value }) => {
        if (value !== null) props.onChange(value);
      }}
      accessibilityLabel={props.label}
      testID={props.testID}
      offset={4}
      popupClass={isMobile ? "rounded-t-2xl rounded-b-none pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]" : "min-w-44"}
      renderItem={(entry) => (
        <View testID={`${props.testID ?? "history-filter"}-option:${entry.value}`}>
          <Text class={isMobile ? "text-base text-popover-foreground" : "text-sm text-popover-foreground"}>{entry.title}</Text>
        </View>
      )}
      trigger={
        <View
          style={{ minWidth: Math.ceil(64 + 56 * Math.max(1, fontScale())) }}
          class={`${isMobile ? "min-h-12 rounded-(--radius)" : "h-7 rounded-lg"} flex-row items-center gap-1.5 border bg-background px-2.5 hover:bg-interactive-hover active:bg-interactive-pressed aria-expanded:bg-interactive-hover focus-visible:ring-2 focus-visible:ring-ring ${colorMotion} ${active() ? "border-primary/45" : "border-input"}`}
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
