import { fontScale, Keyboard, linkedSignal, signal, Text, View, windowSize } from "nsh";
import type { InputRef, ViewRef } from "nsh";
import { createSearchLinkTimer, SearchInput } from "../ui/SearchField";
import {
  SEARCH_SCOPES,
  searchScopeLabel,
  type SearchScope,
  SEARCH_STATUS_FILTERS,
  searchStatusFilterLabel,
  type SearchStatusFilter,
} from "../shared/liveSearch";
import {
  clearLiveSearchHistory,
  initializeLiveSearchHistory,
  liveSearchHistoryEntries,
  removeLiveSearch,
} from "./liveSearchHistory";
import type { LiveSiteId } from "./types";
import { Icon, IconButton, Select } from "../ui";
import { looksLikeRoomLink, parseRoomLink } from "./liveModel";
import { SearchPopup } from "../ui/SearchPopup";
import { browseSearchFrameClass, browseSearchRowClass, searchHitSlop, selectTriggerClass } from "../ui/styles";
import { isMobile } from "../shell/device";

function isSearchScope(value: string): value is SearchScope {
  return SEARCH_SCOPES.some((scope) => scope.value === value);
}

export function LiveSearchBar(props: {
  active: () => boolean;
  compact: boolean;
  siteId: () => LiveSiteId;
  draft: () => string;
  scope: () => SearchScope;
  statusFilter: () => SearchStatusFilter;
  hasQuery: () => boolean;
  siteLabel: () => string;
  placeholder: () => string;
  keywordSearch: () => boolean;
  onDraftChange: (value: string) => void;
  onScopeChange: (scope: SearchScope) => void;
  onStatusFilterChange: (filter: SearchStatusFilter) => void;
  onSearch: (reusedKeyword?: string) => void;
  inputRef: (node: InputRef | null) => void;
}) {
  initializeLiveSearchHistory();

  const anchor = signal<ViewRef | null>(null);
  const anchorWidth = signal(0);
  const historyOpen = linkedSignal(() => {
    props.siteId();
    props.active();
    return false;
  });
  const inputFocused = signal(false);
  const composing = signal(false);
  const history = () => liveSearchHistoryEntries();
  const showHistory = () => !props.compact && props.active() && props.keywordSearch() && !props.hasQuery() && historyOpen() && history().length > 0;
  const scopeItems = () =>
    SEARCH_SCOPES.map((scope) => ({ value: scope.value, title: scope.label }));
  const statusItems = () =>
    SEARCH_STATUS_FILTERS.map((filter) => ({ value: filter.value, title: filter.label }));
  const narrow = () => isMobile && windowSize().width < 560 * Math.max(1, fontScale());
  let input: InputRef | null = null;
  let suppressHistoryFocus = false;
  const linkTimer = createSearchLinkTimer();

  function scheduleLink(value: string) {
    if (composing() || !looksLikeRoomLink(value)) return linkTimer.cancel();
    const site = props.siteId();
    linkTimer.schedule(() => {
      if (props.active() && props.siteId() === site && props.draft() === value && parseRoomLink(value)) submit();
    });
  }

  function focusInput(keepHistoryClosed = false) {
    if (!props.active() || inputFocused() || !input) return;
    suppressHistoryFocus = keepHistoryClosed;
    input.focus();
  }

  function submit() {
    if (composing() || !props.active()) return;
    linkTimer.cancel();
    historyOpen.set(false);
    props.onSearch();
    if (isMobile) Keyboard.dismiss();
  }

  function closeHistory(returnFocus: boolean) {
    historyOpen.set(false);
    if (returnFocus) focusInput(true);
  }

  function onFilterOpen({ open }: { open: boolean }) {
    if (!open) return;
    linkTimer.cancel();
    if (isMobile) Keyboard.dismiss();
  }

  function filterTrigger(icon: "list-filter" | "radio", label: () => string, filtered: () => boolean) {
    return (
      <View
        testID={icon === "list-filter" ? "live-search-scope-trigger" : "live-search-status-trigger"}
        hitSlop={searchHitSlop}
        class={`${selectTriggerClass} h-8 flex-row items-center rounded-(--radius) ${narrow() ? "w-14 justify-center" : "min-w-[92px] gap-2 px-3"}`}
        classList={{ "border-primary": isMobile && filtered() }}
      >
        <If when={narrow() && filtered()} else={
          <Icon name={icon} size={isMobile ? 16 : 14} tone="foreground" />
        }>
          <Text class="truncate text-sm font-medium text-primary" maxFontSizeMultiplier={1.25}>{label()}</Text>
        </If>
        <If when={!narrow()}>
          <Text class={`text-foreground ${isMobile ? "text-base" : "text-sm"}`}>{label()}</Text>
          <Icon name="chevron-down" size={14} tone="muted" />
        </If>
      </View>
    );
  }

  return (
    <View
      role="search"
      accessibilityLabel="直播搜索"
      ref={(node) => anchor.set(node)}
      onLayout={({ bounds }) => anchorWidth.set(bounds.size.width)}
      class={`${browseSearchRowClass} flex-1`}
    >
      <View
        testID="live-search-frame"
        onFocusOut={() => closeHistory(false)}
        class={browseSearchFrameClass}
      >
        <SearchInput
          testID="live-search-input"
          ref={(node) => { input = node; props.inputRef(node); }}
          value={props.draft()}
          onChange={({ value }) => {
            props.onDraftChange(value);
            scheduleLink(value);
          }}
          submitBehavior="submit"
          returnKeyType={props.keywordSearch() ? "search" : "go"}
          onCompositionChange={({ composing: active }) => {
            composing.set(active);
            scheduleLink(props.draft());
          }}
          onSubmit={submit}
          autoFocus={!props.hasQuery()}
          onFocus={() => {
            inputFocused.set(true);
            if (!suppressHistoryFocus && props.keywordSearch()) historyOpen.set(true);
            suppressHistoryFocus = false;
          }}
          onBlur={() => inputFocused.set(false)}
          placeholder={isMobile ? (props.keywordSearch() ? "搜索直播或输入链接" : "输入数字房号或直播间链接") : props.placeholder()}
          accessibilityLabel={
            props.keywordSearch()
              ? `在${props.siteLabel()}按${searchScopeLabel(props.scope())}搜索直播，或输入频道、主播、直播链接`
              : `输入${props.siteLabel()}数字房号或直播间链接`
          }
          accessibilityState={props.keywordSearch() ? { expanded: showHistory(), hasPopup: true } : undefined}
          autoCorrect={false}
        />
        <If when={props.draft().length > 0}>
          <IconButton
            icon="x"
            size={isMobile ? "searchIcon" : "iconXs"}
            iconSize={14}
            label="清除直播搜索输入"
            placement="top"
            testID="live-search-clear"
            onPress={() => { linkTimer.cancel(); props.onDraftChange(""); focusInput(); }}
          />
        </If>
        <IconButton
          icon="search"
          size={isMobile ? "searchIcon" : "iconXs"}
          label={props.keywordSearch() ? `按${searchScopeLabel(props.scope())}搜索 ${props.siteLabel()} 直播` : "按房号进入抖音直播间"}
          testID="live-search-submit"
          placement="top"
          onPress={submit}
        />
        <SearchPopup
          anchor={anchor()}
          width={anchorWidth()}
          open={showHistory()}
          inputFocused={inputFocused() && !composing()}
          items={history()}
          historyType="直播"
          history={{ clear: clearLiveSearchHistory, remove: removeLiveSearch }}
          testID="live-search-history"
          onFocusInput={focusInput}
          onClose={closeHistory}
          onSelect={(keyword) => {
            closeHistory(!isMobile);
            linkTimer.cancel();
            props.onSearch(keyword);
            if (isMobile) Keyboard.dismiss();
          }}
        />
      </View>
      <If when={props.keywordSearch()}>
        <Select
          class="shrink-0"
          items={scopeItems()}
          value={props.scope()}
          onOpenChange={onFilterOpen}
          onChange={({ value }) => {
            if (value !== null && isSearchScope(value)) props.onScopeChange(value);
          }}
          accessibilityLabel={`搜索范围，当前 ${searchScopeLabel(props.scope())}`}
          testID="live-search-scope"
          offset={4}
          popupClass={isMobile ? undefined : "min-w-40"}
          itemClass={isMobile ? "text-base" : undefined}
          trigger={filterTrigger("list-filter", () => searchScopeLabel(props.scope()), () => props.scope() !== "all")}
        />
        <Select
          class="shrink-0"
          items={statusItems()}
          value={props.statusFilter()}
          onOpenChange={onFilterOpen}
          onChange={({ value }) => {
            if (value === "all" || value === "live" || value === "offline") props.onStatusFilterChange(value);
          }}
          accessibilityLabel={`直播状态筛选，当前 ${searchStatusFilterLabel(props.statusFilter())}`}
          testID="live-search-status-filter"
          offset={4}
          popupClass={isMobile ? undefined : "min-w-32"}
          itemClass={isMobile ? "text-base" : undefined}
          trigger={filterTrigger("radio", () => searchStatusFilterLabel(props.statusFilter()), () => props.statusFilter() !== "all")}
        />
      </If>
    </View>
  );
}
