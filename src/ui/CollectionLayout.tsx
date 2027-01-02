import { cleanup, context, Keyboard, safeArea, Scroll, signal, Text, View, windowSize, type JSX } from "nsh";
import type { ScrollbarTheme } from "nsh/base";
import { Button } from "./Button";
import { Sheet } from "./Sheet";
import { Icon, type IconName } from "./Icon";
import { layout } from "./tokens";
import { browseWidthClass } from "./styles";
import { isMobile } from "../shell/device";

export const collectionListClass = `min-h-0 flex-1 ${isMobile ? "-mr-3" : "-mr-5"}`;
export const collectionListPaddingRight = isMobile ? 12 : 20;
export const collectionScrollbar: ScrollbarTheme = {
  mode: "hover",
  minThumbLength: 48,
  vertical: {
    class: "absolute inset-y-0 right-0 w-2.5 px-0.5",
    thumbClass: "rounded-full bg-muted-foreground/40",
  },
};

export type CollectionFilterHeaderEntry = {
  label: () => string;
  summary: () => string | undefined;
  open: () => boolean;
  triggerTestID: () => string;
  onOpen: () => void;
};

export type CollectionFilterHeaderSlot = {
  register: (entry: CollectionFilterHeaderEntry) => () => void;
};

export const CollectionFilterHeader = context<CollectionFilterHeaderSlot | undefined>(undefined);

export function collectionColumns(minimumWidth = 272, filterSidebar = true): number {
  const availableWidth = isMobile
    ? windowSize().width - safeArea().left - safeArea().right - 24
    : windowSize().width - layout.sidebarWidth - 40 - (filterSidebar ? 208 + 16 : 0);
  return Math.max(1, Math.floor((availableWidth + 10) / (minimumWidth + 10)));
}

export function CollectionFilters(props: {
  label: string;
  summary?: string;
  testID?: string;
  triggerTestID?: string;
  search?: JSX.Element;
  children?: JSX.Element;
}) {
  if (!isMobile) {
    return (
      <View class="mt-3 min-h-0 w-52 shrink-0 flex-col gap-2 border-r border-border-subtle pr-3">
        {props.search}
        {props.children}
      </View>
    );
  }
  const open = signal(false);
  const search = props.search;
  const headerSlot = CollectionFilterHeader();
  const useHeaderTrigger = Boolean(headerSlot && !search);
  if (headerSlot && !search) {
    cleanup(headerSlot.register({
      label: () => props.label,
      summary: () => props.summary,
      open,
      triggerTestID: () => props.triggerTestID ?? "collection-filters-toggle",
      onOpen: () => { Keyboard.dismiss(); open.set(true); },
    }));
  }
  const highlighted = () => open() || Boolean(props.summary);
  return (
    <>
      <If when={!useHeaderTrigger}>
        <View class="shrink-0 flex-row items-center gap-2">
          {search}
          <Button
            variant={highlighted() ? "ghost" : "secondary"}
            size="touch"
            selected={highlighted()}
            accessibilityState={{ expanded: open() }}
            accessibilityLabel={`筛选与分组：${props.summary || props.label}`}
            testID={props.triggerTestID ?? "collection-filters-toggle"}
            onPress={() => { Keyboard.dismiss(); open.set(true); }}
          >
            <Icon name="list-filter" size={18} tone={highlighted() ? "selection-foreground" : "foreground"} />
            <Text class={`text-base font-medium ${highlighted() ? "text-selection-foreground" : "text-foreground"}`}>
              {search ? "筛选" : "筛选与分组"}
            </Text>
          </Button>
          <If when={!search && props.summary}>
            <Text class="min-w-0 flex-1 truncate text-sm text-muted-foreground">{props.summary}</Text>
          </If>
        </View>
      </If>
      <If when={useHeaderTrigger && props.summary}>
        <Text testID="collection-filters-summary" class="shrink-0 truncate px-1 text-xs text-muted-foreground">
          {props.summary}
        </Text>
      </If>
      <Sheet
        open={open()}
        onOpenChange={({ open: next }) => open.set(next)}
        accessibilityLabel={props.label}
        closeOnSwipe
        grabber
        grabberAccessibilityLabel="调整筛选面板高度"
        detents={[{ fraction: 0.7 }, "large"]}
        popupClass="rounded-t-2xl pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
      >
        <View class="shrink-0 flex-row items-center gap-2 border-b border-border-subtle pl-4 pr-2">
          <Text role="header" class="min-w-0 flex-1 truncate text-lg font-semibold text-foreground">{props.label}</Text>
          <Button label="完成" size="touch" variant="ghost" testID="collection-filters-done" onPress={() => open.set(false)} />
        </View>
        <Scroll class="min-h-0 flex-1" contentClass="gap-2 p-4" testID={props.testID} accessibilityLabel={props.label}>
          {props.children}
        </Scroll>
      </Sheet>
    </>
  );
}

export function CollectionLayout(props: {
  sidebarLabel: string;
  filterSummary?: string;
  sidebarTestID?: string;
  sidebar: JSX.Element;
  children?: JSX.Element;
}) {
  if (isMobile) {
    return (
      <View class={`${browseWidthClass} min-h-0 flex-1 flex-col gap-2 px-3 pb-4 pt-2`}>
        <CollectionFilters label={props.sidebarLabel} testID={props.sidebarTestID} summary={props.filterSummary}>
          {props.sidebar}
        </CollectionFilters>
        <View class="min-h-0 flex-1 gap-2">{props.children}</View>
      </View>
    );
  }
  return (
    <View class={`${browseWidthClass} min-h-0 flex-1 flex-row gap-4 px-5 pb-5 pt-5`}>
      <Scroll
        smoothWheel
        class="mt-3 min-h-0 w-52 shrink-0"
        contentClass="gap-1 border-r border-border pr-3"
        role="navigation"
        accessibilityLabel={props.sidebarLabel}
        testID={props.sidebarTestID}
        scrollbar={false}
      >
        {props.sidebar}
      </Scroll>
      <View class="min-w-0 flex-1 gap-2">{props.children}</View>
    </View>
  );
}

export function CollectionOption(props: {
  label: string;
  count: number;
  selected: boolean;
  icon?: IconName;
  testID?: string;
  onPress: () => void;
}) {
  return (
    <Button
      variant="row"
      size={isMobile ? "touch" : "compact"}
      selected={props.selected}
      class={`${isMobile ? "" : "h-[30px]"} w-full justify-start gap-1.5 px-2.5`}
      accessibilityLabel={`${props.label} ${props.count}`}
      testID={props.testID}
      onPress={props.onPress}
    >
      <If when={props.icon}>{(icon) => <Icon name={icon()} size={16} tone="foreground" />}</If>
      <Text class={`min-w-0 flex-1 truncate font-medium text-foreground ${isMobile ? "text-base" : "text-[12.8px] leading-[19.2px]"}`}>
        {props.label}
      </Text>
      <Text class="shrink-0 text-xs tabular-nums text-muted-foreground">{props.count}</Text>
    </Button>
  );
}
