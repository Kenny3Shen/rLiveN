import { effect, fontScale, Keyboard, keymap, linkedSignal, Scroll, signal, Text, View, windowSize } from "nsh";
import type { InputRef, ViewRef } from "nsh";
import { Input } from "nsh/base";
import {
  SEARCH_SCOPES,
  searchScopeLabel,
  type SearchScope,
} from "../shared/liveSearch";
import {
  clearLiveSearchHistory,
  initializeLiveSearchHistory,
  liveSearchHistoryEntries,
  removeLiveSearch,
} from "./liveSearchHistory";
import type { LiveSiteId } from "./types";
import { Button, Icon, IconButton, Select } from "../ui";
import { Popover } from "../ui/Popover";
import { colorMotion } from "../ui/motion";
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
  hasQuery: () => boolean;
  siteLabel: () => string;
  placeholder: () => string;
  keywordSearch: () => boolean;
  onDraftChange: (value: string) => void;
  onScopeChange: (scope: SearchScope) => void;
  onSearch: () => void;
  onDirectOpen: () => void;
  onReuseSearch: (keyword: string) => void;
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
  const historyItems = new Map<string, ViewRef>();
  const phoneLayout = () => isMobile && windowSize().width < (props.compact ? 500 : 600);
  let input: InputRef | null = null;
  let suppressHistoryFocus = false;

  effect(() => {
    if (!inputFocused() || composing() || !showHistory()) return;
    return keymap.bind("down", () => historyItems.get(history()[0])?.focus(), {
      when: "always",
      forFocus: true,
    });
  });

  function focusInput(keepHistoryClosed = false) {
    if (!props.active() || inputFocused() || !input) return;
    suppressHistoryFocus = keepHistoryClosed;
    input.focus();
  }

  function submitKeyword() {
    historyOpen.set(false);
    props.onSearch();
    if (isMobile) Keyboard.dismiss();
  }

  function submitDirect() {
    historyOpen.set(false);
    props.onDirectOpen();
    if (isMobile) Keyboard.dismiss();
  }

  function closeHistory(returnFocus: boolean) {
    historyOpen.set(false);
    if (returnFocus) focusInput(true);
  }

  function removeHistory(keyword: string) {
    const index = history().indexOf(keyword);
    removeLiveSearch(keyword);
    const next = history()[index] ?? history()[index - 1];
    if (next) historyItems.get(next)?.focus();
    else closeHistory(true);
  }

  return (
    <View
      role="search"
      accessibilityLabel="直播搜索"
      class="min-w-0 flex-1 flex-row flex-wrap items-center gap-2"
    >
      <View
        ref={(node) => anchor.set(node)}
        onLayout={({ bounds }) => anchorWidth.set(bounds.size.width)}
        onFocusOut={() => closeHistory(false)}
        class={`min-w-0 flex-row items-center rounded-(--radius) border border-input bg-background pl-3 pr-1 focus-within:ring-2 focus-within:ring-ring ${phoneLayout() ? "w-full" : "flex-1"} ${isMobile ? "min-h-12 gap-2" : "h-8 gap-1"}`}
      >
        <Input
          testID="live-search-input"
          ref={(node) => { input = node; props.inputRef(node); }}
          value={props.draft()}
          onChange={({ value }) => props.onDraftChange(value)}
          submitBehavior="submit"
          returnKeyType={props.keywordSearch() ? "search" : "go"}
          onCompositionChange={({ composing: active }) => composing.set(active)}
          onSubmit={() => {
            if (composing()) return;
            if (props.keywordSearch()) submitKeyword();
            else submitDirect();
          }}
          autoFocus={!props.hasQuery()}
          onFocus={() => {
            inputFocused.set(true);
            if (!suppressHistoryFocus && props.keywordSearch()) historyOpen.set(true);
            suppressHistoryFocus = false;
          }}
          onBlur={() => inputFocused.set(false)}
          placeholder={isMobile ? (props.keywordSearch() ? "搜索直播或输入房间链接" : "输入数字房号或直播间链接") : props.placeholder()}
          accessibilityLabel={
            props.keywordSearch()
              ? `在${props.siteLabel()}按${searchScopeLabel(props.scope())}搜索直播，或输入频道、主播、直播链接`
              : `输入${props.siteLabel()}数字房号或直播间链接`
          }
          accessibilityState={props.keywordSearch() ? { expanded: showHistory(), hasPopup: true } : undefined}
          autoCorrect={false}
          class={`min-w-0 flex-1 bg-transparent text-foreground placeholder:text-muted-foreground focus-visible:outline-none ${isMobile ? "text-base" : "text-sm"}`}
        />
        <If when={props.draft().length > 0}>
          <IconButton
            icon="x"
            size={isMobile ? "touchIcon" : "iconXs"}
            iconSize={isMobile ? 20 : 14}
            label="清除直播搜索输入"
            placement="top"
            testID="live-search-clear"
            onPress={() => { props.onDraftChange(""); focusInput(); }}
          />
        </If>
        <If when={props.keywordSearch()}>
          <IconButton
            icon="search"
            size={isMobile ? "touchIcon" : "iconXs"}
            iconSize={isMobile ? 20 : 16}
            label={`按${searchScopeLabel(props.scope())}搜索 ${props.siteLabel()} 直播`}
            testID="live-search-submit"
            placement="top"
            onPress={submitKeyword}
          />
        </If>
        <Popover
          class="absolute"
          anchor={anchor()}
          open={showHistory()}
          placement="bottom"
          align="start"
          offset={6}
          margin={12}
          popupStyle={{ width: anchorWidth() || undefined }}
          onOpenChange={({ open, reason }) => {
            if (!open) closeHistory(reason === "cancel");
          }}
        >
          <View testID="live-search-history" role="group" accessibilityLabel="最近搜索">
            <View class={`flex-row items-center justify-between gap-2 border-b border-border-subtle ${isMobile ? "min-h-12 pl-3 pr-1" : "px-3 py-1.5"}`}>
              <Text role="header" accessibilityLevel={2} class="text-xs text-muted-foreground">
                最近搜索
              </Text>
              <Button
                label="清空"
                variant="ghost"
                size={isMobile ? "touch" : "compact"}
                accessibilityLabel="清空最近搜索"
                testID="live-search-history-clear"
                onPress={() => { clearLiveSearchHistory(); closeHistory(true); }}
              />
            </View>
            <Scroll class="max-h-60" contentClass="px-1 py-1">
              <Each of={history()} key={(keyword) => keyword}>
                {(keyword) => (
                  <View class={`flex-row items-center ${isMobile ? "gap-2" : "gap-1"}`}>
                    <Button
                      variant="row"
                      size={isMobile ? "touch" : "sm"}
                      class="min-w-0 flex-1 justify-start px-2"
                      accessibilityLabel={`复用最近搜索 ${keyword()}`}
                      viewRef={(node) => {
                        if (node) historyItems.set(keyword(), node);
                        else historyItems.delete(keyword());
                      }}
                      onPress={() => {
                        closeHistory(!isMobile);
                        props.onReuseSearch(keyword());
                        if (isMobile) Keyboard.dismiss();
                      }}
                    >
                      <Icon name="search" size={isMobile ? 16 : 14} />
                      <Text class={`min-w-0 flex-1 truncate text-left text-foreground ${isMobile ? "text-base" : "text-sm"}`}>
                        {keyword()}
                      </Text>
                    </Button>
                    <IconButton
                      icon="trash"
                      label={`删除最近搜索 ${keyword()}`}
                      size={isMobile ? "touchIcon" : "iconXs"}
                      class={isMobile ? undefined : "mr-1"}
                      onPress={() => removeHistory(keyword())}
                    />
                  </View>
                )}
              </Each>
            </Scroll>
          </View>
        </Popover>
      </View>
      <If when={props.keywordSearch()}>
        <View class={phoneLayout() ? "min-w-0 flex-1" : "shrink-0"}>
          <Select
            class={phoneLayout() ? "w-full" : undefined}
            items={scopeItems()}
            value={props.scope()}
            onOpenChange={({ open }) => { if (isMobile && open) Keyboard.dismiss(); }}
            onChange={({ value }) => {
              if (value !== null && isSearchScope(value)) props.onScopeChange(value);
            }}
            accessibilityLabel={`搜索范围，当前 ${searchScopeLabel(props.scope())}`}
            testID="live-search-scope"
            offset={4}
            popupClass={isMobile ? undefined : "min-w-40"}
            itemClass={isMobile ? "text-base" : undefined}
            trigger={
              <View
                class={`flex-row items-center gap-2 rounded-(--radius) border border-input bg-background px-3 text-foreground outline-none hover:bg-interactive-hover active:bg-interactive-pressed aria-expanded:bg-interactive-hover focus-visible:ring-2 focus-visible:ring-ring ${colorMotion} ${phoneLayout() ? "w-full min-w-28" : "min-w-[92px]"} ${isMobile ? "min-h-12" : "h-8"}`}
                style={isMobile && !phoneLayout() ? { minWidth: Math.ceil(72 + 48 * fontScale()) } : undefined}
              >
                <Icon name="list-filter" size={isMobile ? 16 : 14} tone="foreground" />
                <Text class={`min-w-0 flex-1 truncate text-foreground ${isMobile ? "text-base" : "text-sm"}`}>
                  {searchScopeLabel(props.scope())}
                </Text>
                <Icon name="chevron-down" size={14} tone="muted" />
              </View>
            }
          />
        </View>
      </If>
      <If when={props.draft().length > 0 || !props.keywordSearch()}>
        <Button
          label="打开"
          variant="secondary"
          size={isMobile ? "touch" : "sm"}
          class={phoneLayout() && !props.keywordSearch() ? "w-full" : undefined}
          accessibilityLabel={`打开 ${props.siteLabel()} 直播间`}
          testID="live-direct-submit"
          onPress={submitDirect}
        />
      </If>
    </View>
  );
}
