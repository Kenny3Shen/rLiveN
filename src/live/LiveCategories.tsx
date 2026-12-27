import { computed, fontScale, Image, List, resource, safeArea, signal, Text, View, windowSize, type ViewRef } from "nsh";
import { ImageCache } from "rlive-native";
import { Button, ChipTab, ChipTabs, EmptyState, Icon, IconButton, LoadingIndicator, PageAction } from "../ui";
import { liveCategoryChips, liveCategoryKey, type CategoryDirectory } from "./liveModel";
import type { LiveSubCategory } from "./types";
import { isMobile } from "../shell/device";
import { coverTitleClass, coverTitleHeight } from "../ui/styles";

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
    <View testID="live-category-bar" class={`mx-auto w-full max-w-[1600px] shrink-0 flex-row items-center gap-2 border-b border-border-subtle ${isMobile ? "h-10 pl-4 pr-1" : "h-10 px-5"}`}>
      <ChipTabs label="直播分类" align="start" compact>
        <ChipTab
          label="推荐"
          fitLabel={isMobile}
          selected={props.selected === null}
          testID="live-category-recommend"
          onPress={() => props.onSelect(null)}
        />
        <Each of={strip().chips} key={({ category }) => liveCategoryKey(category)}>
          {(chip) => (
            <ChipTab
              label={chip().label}
              fitLabel
              selected={props.selected !== null && liveCategoryKey(props.selected) === liveCategoryKey(chip().category)}
              testID={`live-category-chip-${chip().category.parentId}-${chip().category.id}`}
              onPress={() => props.onSelect(chip().category)}
            />
          )}
        </Each>
        <If when={props.directory.status === "loading"}>
          <LoadingIndicator label="正在读取分类" testID="live-category-loading" size={16} class="mx-2" />
        </If>
      </ChipTabs>
      <If when={props.directory.status === "error"}>
        <Button label="重试加载分类" size={isMobile ? "touch" : "sm"} variant="ghost" onPress={props.onRetry} />
      </If>
      <If when={strip().hasCatalog}>
        {isMobile ? (
          <IconButton
            icon="layout-grid"
            size="icon"
            tone="foreground"
            label="全部分类"
            testID="live-category-open"
            viewRef={props.catalogRef}
            onPress={props.onOpenCatalog}
          />
        ) : (
          <PageAction
            icon="layout-grid"
            label="全部分类"
            quiet
            testID="live-category-open"
            viewRef={props.catalogRef}
            onPress={props.onOpenCatalog}
          />
        )}
      </If>
    </View>
  );
}

function LiveCategoryTile(props: { category: LiveSubCategory; selected: boolean; onPress: () => void }) {
  const category = () => props.category;
  const picture = () => category().pic?.trim() || null;
  const source = resource(picture, async (pic) => ({
    pic,
    src: await ImageCache.source(pic).catch(() => null),
  }));
  const failed = signal<string | null>(null);
  const image = () => {
    const result = source();
    return result && result.pic === picture() && result.src !== failed() ? result.src : null;
  };
  const tileId = () => `${category().parentId}-${category().id}`;

  return (
    <Button
      variant="row"
      size={isMobile ? "touch" : "compact"}
      selected={props.selected}
      accessibilityLabel={category().name}
      testID={`live-catalog-option-${tileId()}`}
      onPress={props.onPress}
      class={`h-auto flex-col justify-start rounded-xl px-1 py-1.5 ${isMobile ? "min-w-0" : "w-[74px]"}`}
    >
      <View class={`relative size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted ring-1 ${props.selected ? "ring-primary" : "ring-border-subtle"}`}>
        <If when={image()} else={<Icon name="layout-grid" size={20} testID={`live-catalog-icon-${tileId()}`} />}>
          {(src) => (
            <Image
              src={src()}
              accessible={false}
              accessibilityElementsHidden
              testID={`live-catalog-image-${tileId()}`}
              class="absolute inset-0 size-full object-cover"
              onError={() => failed.set(src())}
            />
          )}
        </If>
      </View>
      <Text
        class={`w-full text-center text-foreground ${isMobile ? coverTitleClass : "h-8 text-xs font-medium leading-4"}`}
        style={{ numberOfLines: 2, minHeight: coverTitleHeight() }}
      >
        {category().name}
      </Text>
    </Button>
  );
}

export function LiveCategoryCatalog(props: Props & {
  inSheet?: boolean;
  onClose?: () => void;
}) {
  const columns = computed(() => {
    const available = Math.min(1600, windowSize().width - safeArea().left - safeArea().right) - 32;
    return Math.max(1, Math.floor((available + 8) / (74 * Math.max(1, fontScale()) + 8)));
  });
  const groups = computed(() => props.directory.items.filter((item) => item.children.length > 0));
  const waiting = () => props.directory.status === "idle" || props.directory.status === "loading";
  return (
    <View testID="live-category-catalog" class={`mx-auto min-h-0 w-full max-w-[1600px] flex-1 ${props.inSheet ? "pt-2 pb-[env(safe-area-inset-bottom)]" : "pt-4"} ${isMobile ? "px-4" : "px-5"}`}>
      <View class={`${props.inSheet ? "mb-3" : "mb-4"} flex-row items-center justify-between gap-2`}>
        <Text role="header" accessibilityLevel={1} class="text-base font-semibold text-foreground">全部分类</Text>
        <If when={props.onClose}>
          <IconButton
            icon="x"
            label="关闭全部分类"
            size="touchIcon"
            testID="live-category-close"
            onPress={props.onClose}
          />
        </If>
      </View>
      <If when={groups().length > 0}>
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
            <View role="group" testID={`live-catalog-group-${group().id}`} accessibilityLabel={group().name} class="gap-3">
              <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-foreground">{group().name}</Text>
              <View
                class={isMobile ? "grid gap-2" : "flex-row flex-wrap gap-x-5 gap-y-4"}
                style={isMobile ? { gridTemplateColumns: `repeat(${columns()}, minmax(0, 1fr))` } : undefined}
              >
                <Each of={group().children} key={liveCategoryKey}>
                  {(child) => (
                    <LiveCategoryTile
                      category={child()}
                      selected={props.selected !== null && liveCategoryKey(props.selected) === liveCategoryKey(child())}
                      onPress={() => props.onSelect(child())}
                    />
                  )}
                </Each>
              </View>
            </View>
          )}
        </List>
      </If>
      <If when={groups().length === 0 && waiting()}>
        <LoadingIndicator label="正在读取直播分类" testID="live-category-catalog-loading" class="flex-1 p-8" />
      </If>
      <If when={groups().length === 0 && !waiting()}>
        <EmptyState
          title={props.directory.error ? "无法加载直播分类" : "暂无直播分类"}
          description={props.directory.error ?? undefined}
          icon="live"
          action={props.directory.error ? <Button label="重试" size={isMobile ? "touch" : "sm"} onPress={props.onRetry} /> : undefined}
        />
      </If>
    </View>
  );
}
