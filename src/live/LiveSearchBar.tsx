import { effect, Overlay, signal, Text, View } from "nsh";
import type { ViewRef } from "nsh";
import { Input, Select } from "nsh/base";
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
import { Button, IconButton } from "../ui";

const SELECT_POPUP_CLASS =
  "min-w-40 rounded-(--radius) border border-border bg-popover p-1 shadow-lg";
const SELECT_ITEM_CLASS =
  "rounded-(--radius-sm) px-2.5 py-2 text-sm text-popover-foreground hover:bg-muted focus:bg-muted selected:bg-muted selected:font-medium";

function isSearchScope(value: string): value is SearchScope {
  return SEARCH_SCOPES.some((scope) => scope.value === value);
}

export function LiveSearchBar(props: {
  siteId: () => LiveSiteId;
  draft: () => string;
  scope: () => SearchScope;
  siteLabel: () => string;
  placeholder: () => string;
  keywordSearch: () => boolean;
  onDraftChange: (value: string) => void;
  onScopeChange: (scope: SearchScope) => void;
  onSearch: () => void;
  onClearSearch: () => void;
  onDirectOpen: () => void;
  onReuseSearch: (keyword: string) => void;
}) {
  initializeLiveSearchHistory();

  const anchor = signal<ViewRef | null>(null);
  const historyOpen = signal(false);
  const history = () => liveSearchHistoryEntries();
  const scopeItems = () =>
    SEARCH_SCOPES.map((scope) => ({ value: scope.value, title: scope.label }));

  effect(() => {
    props.siteId();
    historyOpen.set(false);
  });

  function submitKeyword() {
    historyOpen.set(false);
    props.onSearch();
  }

  function submitDirect() {
    historyOpen.set(false);
    props.onDirectOpen();
  }

  return (
    <View
      role="search"
      accessibilityLabel="直播搜索"
      class="flex-row items-center gap-2"
    >
      <View
        ref={(node) => anchor.set(node)}
        class="h-9 min-w-0 flex-1 flex-row items-center gap-2 rounded-(--radius) border border-input bg-background px-2.5 focus-within:ring-2 focus-within:ring-ring"
      >
        <Input
          testID="live-search-input"
          value={props.draft()}
          onChange={({ value }) => props.onDraftChange(value)}
          onSubmit={props.keywordSearch() ? submitKeyword : submitDirect}
          onFocus={() => {
            if (props.keywordSearch()) historyOpen.set(true);
          }}
          placeholder={props.placeholder()}
          accessibilityLabel={
            props.keywordSearch()
              ? `在${props.siteLabel()}按${searchScopeLabel(props.scope())}搜索直播，或输入频道、主播、直播链接`
              : `输入${props.siteLabel()}数字房号或直播间链接`
          }
          autoCorrect={false}
          class="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none"
        />
        <If when={props.draft().length > 0}>
          <Button
            label="清除"
            variant="ghost"
            size="sm"
            accessibilityLabel="清除直播搜索输入"
            testID="live-search-clear"
            onPress={props.onClearSearch}
          />
        </If>
      </View>
      <If when={props.keywordSearch()}>
        <View class="w-40 shrink-0">
          <Select
            items={scopeItems()}
            value={props.scope()}
            onChange={({ value }) => {
              if (value !== null && isSearchScope(value)) props.onScopeChange(value);
            }}
            accessibilityLabel={`搜索范围，当前 ${searchScopeLabel(props.scope())}`}
            testID="live-search-scope"
            offset={4}
            popupClass={SELECT_POPUP_CLASS}
            backdropClass="bg-background/45"
            itemClass={SELECT_ITEM_CLASS}
            trigger={
              <View class="h-9 w-full flex-row items-center gap-2 rounded-(--radius) border border-border bg-background px-2.5 hover:bg-muted active:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring">
                <Text class="shrink-0 text-sm text-muted-foreground">范围</Text>
                <Text class="min-w-0 flex-1 truncate text-sm text-foreground">
                  {searchScopeLabel(props.scope())}
                </Text>
                <Text class="text-sm text-muted-foreground">▾</Text>
              </View>
            }
          />
        </View>
        <Button
          label="搜索"
          variant="primary"
          size="sm"
          accessibilityLabel={`按${searchScopeLabel(props.scope())}搜索 ${props.siteLabel()} 直播`}
          testID="live-search-submit"
          onPress={submitKeyword}
        />
      </If>
      <Button
        label="打开"
        variant="secondary"
        size="sm"
        accessibilityLabel={`打开 ${props.siteLabel()} 直播间`}
        testID="live-direct-submit"
        onPress={submitDirect}
      />

      <If when={props.keywordSearch() && historyOpen() && history().length > 0}>
        <Overlay
          anchor={anchor()}
          placement="bottom"
          align="start"
          offset={6}
          margin={12}
          onPressOutside={() => historyOpen.set(false)}
          onCancel={() => historyOpen.set(false)}
        >
          <View
            testID="live-search-history"
            role="group"
            accessibilityLabel="最近搜索"
            class="w-[30rem] flex-col overflow-hidden rounded-(--radius) border border-border bg-popover p-1 shadow-lg"
          >
            <View class="flex-row items-center justify-between gap-2 px-2 py-1.5">
              <Text role="header" accessibilityLevel={2} class="text-sm font-medium text-foreground">
                最近搜索
              </Text>
              <Button
                label="清空"
                variant="ghost"
                size="compact"
                accessibilityLabel="清空最近搜索"
                testID="live-search-history-clear"
                onPress={clearLiveSearchHistory}
              />
            </View>
            <Each of={history()} key={(keyword) => keyword}>
              {(keyword) => (
                <View class="flex-row items-center gap-1">
                  <Button
                    variant="ghost"
                    size="sm"
                    class="min-w-0 flex-1 justify-start px-2"
                    accessibilityLabel={`复用最近搜索 ${keyword()}`}
                    onPress={() => {
                      historyOpen.set(false);
                      props.onReuseSearch(keyword());
                    }}
                  >
                    <Text class="min-w-0 flex-1 truncate text-left text-sm text-foreground">
                      {keyword()}
                    </Text>
                  </Button>
                  <IconButton
                    icon="x"
                    label={`删除最近搜索 ${keyword()}`}
                    size="iconXs"
                    class="mr-1"
                    onPress={() => removeLiveSearch(keyword())}
                  />
                </View>
              )}
            </Each>
          </View>
        </Overlay>
      </If>
    </View>
  );
}
