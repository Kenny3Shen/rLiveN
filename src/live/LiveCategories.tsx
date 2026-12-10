import { computed, List, Scroll, Text, View, type ViewRef } from "nsh";
import { Button, ChipTab, ChipTabs, EmptyState, IconButton } from "../ui";
import { liveCategoryChips, liveCategoryKey, type CategoryDirectory } from "./liveModel";
import type { LiveSubCategory } from "./types";

type Props = {
  directory: CategoryDirectory;
  selected: LiveSubCategory | null;
  onSelect: (category: LiveSubCategory | null) => void;
  onRetry: () => void;
};

export function LiveCategoryBar(props: Props & {
  onOpenCatalog: () => void;
  catalogRef: (node: ViewRef | null) => void;
}) {
  const strip = computed(() => liveCategoryChips(props.directory.items, props.selected));
  return (
    <View testID="live-category-bar" class="mx-auto h-12 w-full max-w-[1600px] shrink-0 flex-row items-center gap-2 border-b border-border-subtle px-5">
      <Scroll horizontal class="h-full min-w-0 flex-1">
        <ChipTabs label="直播分类">
          <ChipTab
            label="推荐"
            selected={props.selected === null}
            testID="live-category-recommend"
            onPress={() => props.onSelect(null)}
          />
          <Each of={strip().chips} key={({ category }) => liveCategoryKey(category)}>
            {(chip) => (
              <ChipTab
                label={chip().label}
                selected={props.selected !== null && liveCategoryKey(props.selected) === liveCategoryKey(chip().category)}
                testID={`live-category-chip-${chip().category.parentId}-${chip().category.id}`}
                onPress={() => props.onSelect(chip().category)}
              />
            )}
          </Each>
          <If when={props.directory.status === "loading"}>
            <Text accessibilityLiveRegion="polite" class="px-2 text-xs text-muted-foreground">正在读取分类</Text>
          </If>
        </ChipTabs>
      </Scroll>
      <If when={props.directory.status === "error"}>
        <Button label="重试加载分类" size="sm" variant="ghost" onPress={props.onRetry} />
      </If>
      <If when={strip().hasCatalog}>
        <IconButton
          icon="panels"
          label="全部分类"
          size="iconSm"
          testID="live-category-open"
          viewRef={props.catalogRef}
          onPress={props.onOpenCatalog}
        />
      </If>
    </View>
  );
}

export function LiveCategoryCatalog(props: Props) {
  const groups = computed(() => props.directory.items.filter((item) => item.children.length > 0));
  return (
    <View testID="live-category-catalog" class="mx-auto min-h-0 w-full max-w-[1600px] flex-1 px-5 pt-4">
      <Text role="header" accessibilityLevel={1} class="mb-4 text-base font-semibold text-foreground">全部分类</Text>
      <If when={groups().length > 0} else={
        <EmptyState
          title={props.directory.error ? "无法加载直播分类" : props.directory.status === "ready" ? "暂无直播分类" : "正在读取直播分类"}
          description={props.directory.error ?? undefined}
          icon="live"
          action={props.directory.error ? <Button label="重试" size="sm" onPress={props.onRetry} /> : undefined}
        />
      }>
        <List
          testID="live-category-catalog-list"
          each={groups()}
          keyExtractor={(group) => group.id}
          estimatedItemSize={144}
          accessibilityLabel="全部直播分类"
          class="min-h-0 flex-1"
          contentClass="gap-4 pb-5"
        >
          {(group) => (
            <View role="group" testID={`live-catalog-group-${group().id}`} accessibilityLabel={group().name} class="gap-2">
              <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-foreground">{group().name}</Text>
              <View class="flex-row flex-wrap gap-2">
                <Each of={group().children} key={liveCategoryKey}>
                  {(child) => (
                    <Button
                      label={child().name}
                      variant="row"
                      size="compact"
                      selected={props.selected !== null && liveCategoryKey(props.selected) === liveCategoryKey(child())}
                      testID={`live-catalog-option-${child().parentId}-${child().id}`}
                      onPress={() => props.onSelect(child())}
                    />
                  )}
                </Each>
              </View>
            </View>
          )}
        </List>
      </If>
    </View>
  );
}
