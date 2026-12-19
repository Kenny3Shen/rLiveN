import { effect, fontScale, List, signal, Text, token, View, type JSX, type ListRef } from "nsh";
import { Button as BaseButton, Collapsible } from "nsh/base";
import { Icon, SwapIcon, type IconName } from "./Icon";
import { colorMotion, controlMotion, iconMotion, revealSpring, skeletonMotion, spinMotion, thumbMotion } from "./motion";
import { TooltipHint } from "./Tooltip";
import { isMobile } from "../shell/device";

const CARD_SHAPE = "min-w-0 shrink-0 overflow-hidden rounded-[16.8px]";
const DETAIL_CARD_CLASS = `${CARD_SHAPE} border border-border-subtle bg-card/75 shadow-sm`;
const FOCUS_CLASS = "focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const LIST_TOP = 4;
const LIST_BOTTOM = 8;
const LIST_MAX_HEIGHT = 256;

export const mediaSidebarStackClass = "min-w-0 gap-2 px-3 pt-2 pb-4";
export const mediaSidebarCoverCardHeight = 88;

export function SidebarInfoCard(props: { children?: JSX.Element; testID?: string }) {
  return <View testID={props.testID} class={`${DETAIL_CARD_CLASS} px-2.5 py-2`}>{props.children}</View>;
}

export function SidebarTag(props: { label: string; onPress: () => void }) {
  return (
    <BaseButton
      accessibilityLabel={`搜索标签 ${props.label}`}
      class={`min-h-5 max-w-full shrink-0 items-center justify-center rounded-full border border-border px-2 hover:bg-muted active:bg-foreground/15 ${FOCUS_CLASS} ${controlMotion}`}
      onPress={props.onPress}
    >
      <Text class="max-w-full truncate text-xs font-medium leading-4 text-foreground">{props.label}</Text>
    </BaseButton>
  );
}

export function SidebarDisclosure(props: {
  label: string;
  title?: string;
  count?: string;
  accessibilityDescription?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  variant: "section" | "title";
  testID?: string;
  summary?: JSX.Element;
  children?: JSX.Element;
}) {
  const section = () => props.variant === "section";
  const labelClass = () => section() && props.title ? "shrink-0" : `min-w-0 shrink ${section() || !props.open ? "truncate" : ""}`;
  return (
    <Collapsible
      class={section() ? DETAIL_CARD_CLASS : "min-w-0"}
      open={props.open}
      reveal
      revealSpring={revealSpring}
      content={props.children}
    >
      <BaseButton
        expanded={props.open}
        accessibilityLabel={props.title ? `${props.label}：${props.title}` : props.label}
        accessibilityDescription={props.accessibilityDescription}
        testID={props.testID}
        class={`min-w-0 shrink-0 flex-row items-center ${FOCUS_CLASS} ${colorMotion} ${section()
          ? "min-h-[37px] gap-2 px-2 pr-3 aria-expanded:bg-muted hover:bg-muted/75 active:bg-muted"
          : "min-h-6 gap-1 rounded-md hover:bg-muted/45 active:bg-muted/65"}`}
        onPress={() => props.onOpenChange(!props.open)}
      >
        <If when={section()}>
          <Icon name="chevron-right" size={12} tone="foreground" class={`${thumbMotion} ${props.open ? "rotate-90" : ""}`} />
        </If>
        <Text class={`${labelClass()} text-sm font-medium leading-5 text-foreground`}>{props.label}</Text>
        <If when={section() && props.title}>
          <Text class="min-w-0 shrink truncate text-sm font-medium leading-5 text-foreground">{props.title}</Text>
        </If>
        <If when={section() && props.count}>
          <Text class="ml-auto shrink-0 text-right text-sm leading-5 tabular-nums text-muted-foreground">{props.count}</Text>
        </If>
        <If when={!section()}>
          <Icon name="chevron-down" size={12} class={`${thumbMotion} ${props.open ? "rotate-180" : ""}`} />
        </If>
      </BaseButton>
      {props.summary}
    </Collapsible>
  );
}

function sidebarRowHeight() {
  return Math.max(isMobile ? 48 : 36, Math.ceil(fontScale() * 20) + (isMobile ? 20 : 12));
}

export function SidebarSelectionList<Item>(props: {
  items: readonly Item[];
  itemKey: (item: Item) => string;
  currentIndex: number;
  open: boolean;
  label: string;
  testID: string;
  children: (item: () => Item, index: () => number) => JSX.Element;
}) {
  const list = signal<ListRef | null>(null);
  effect(() => {
    const currentIndex = props.currentIndex;
    const rowHeight = sidebarRowHeight();
    const node = list();
    if (node && props.open && currentIndex >= 0 && LIST_TOP + (currentIndex + 1) * rowHeight > LIST_MAX_HEIGHT) {
      node.scrollToIndex({ index: currentIndex, viewPosition: 0.5, animated: false });
    }
  });
  return (
    <List
      ref={list.set}
      each={props.items}
      keyExtractor={props.itemKey}
      estimatedItemSize={sidebarRowHeight()}
      testID={props.testID}
      accessibilityLabel={props.label}
      scrollbar={{ mode: "always", minThumbLength: 16, vertical: { class: "absolute inset-y-0 right-0 w-2.5 px-0.5", thumbClass: "rounded-full bg-muted-foreground/40" } }}
      class="shrink-0"
      contentStyle={{ paddingTop: LIST_TOP, paddingBottom: LIST_BOTTOM, paddingLeft: 8, paddingRight: 18 }}
      style={{ height: Math.min(LIST_MAX_HEIGHT, props.items.length * sidebarRowHeight() + LIST_TOP + LIST_BOTTOM) }}
    >
      {props.children}
    </List>
  );
}

export function SidebarSelectionRow(props: {
  number: string;
  title: string;
  duration?: string;
  selected: boolean;
  disabled: boolean;
  testID: string;
  onPress: () => void;
}) {
  return (
    <BaseButton
      selected={props.selected}
      disabled={props.disabled}
      accessibilityLabel={props.title}
      accessibilityDescription={`${props.number}${props.duration ? `，时长 ${props.duration}` : ""}`}
      testID={props.testID}
      style={{ height: sidebarRowHeight() }}
      class={`group w-full min-w-0 shrink-0 flex-row items-center gap-2.5 rounded-(--radius) px-2 selected:bg-primary/10 hover:bg-muted/60 active:bg-muted ${FOCUS_CLASS} ${colorMotion}`}
      onPress={props.onPress}
    >
      <Text class="min-w-7 shrink-0 text-center text-xs leading-4 tabular-nums text-muted-foreground group-selected:font-semibold group-selected:text-primary">{props.number}</Text>
      <Text class="min-w-0 flex-1 truncate text-(length:--text-cover-title) font-medium leading-5 text-foreground">{props.title}</Text>
      <If when={props.duration}>
        <Text class="shrink-0 text-right text-[11px] leading-4 tabular-nums text-muted-foreground">{props.duration}</Text>
      </If>
    </BaseButton>
  );
}

export function SidebarMetric(props: { icon: IconName; label: string; value: string }) {
  return (
    <View accessible role="text" accessibilityLabel={`${props.label} ${props.value}`} class="min-w-0 shrink flex-row items-center gap-0.5">
      <Icon name={props.icon} size={12} />
      <Text class="min-w-0 shrink truncate text-[11px] leading-4 tabular-nums text-muted-foreground">{props.value}</Text>
    </View>
  );
}

export function SidebarFollowButton(props: { followed: boolean; disabled: boolean; busy: boolean; onPress: () => void }) {
  const label = () => props.followed ? "取消关注作者" : "关注作者";
  return (
    <BaseButton
      testID="video-follow-author"
      selected={props.followed}
      busy={props.busy}
      disabled={props.disabled || props.busy}
      accessibilityLabel={label()}
      tooltip={<TooltipHint label={label()} placement="left" />}
      class={`${isMobile ? "size-12" : "size-7"} shrink-0 items-center justify-center rounded-md selected:bg-primary/12 hover:bg-muted/70 active:bg-muted disabled:opacity-40 ${FOCUS_CLASS} ${iconMotion}`}
      onPress={props.onPress}
    >
      <SwapIcon
        name={props.busy ? "loader-circle" : props.followed ? "heart-filled" : "follow"}
        size={16} tone={props.followed ? "primary" : "foreground"}
        class={props.busy ? spinMotion : undefined}
      />
    </BaseButton>
  );
}

export function SidebarCoverCard(props: {
  cover?: JSX.Element;
  title?: string;
  duration?: string;
  accessibilityDescription?: string;
  onPress?: () => void;
  children?: JSX.Element;
}) {
  const frame = `${CARD_SHAPE} flex-row items-center gap-2.5 bg-card p-1.5 shadow-md shadow-card-shadow/30 ring-1 ring-border-subtle`;
  const style = { minHeight: mediaSidebarCoverCardHeight };
  const content = () => <>
    <View class="relative aspect-video w-2/5 shrink-0 items-center justify-center overflow-hidden rounded-[9.6px] bg-muted ring-1 ring-border-subtle">
      {props.cover}
      <If when={props.duration}>
        <View accessibilityElementsHidden class="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-media-stage/55 to-transparent" />
        <Text
          class="absolute bottom-2 right-2 text-[11px] font-medium leading-4 tabular-nums text-media-controls-foreground"
          style={{ textShadow: [{ x: 0, y: 1, blur: 3, color: token("media-title-shadow") }] }}
        >{props.duration}</Text>
      </If>
    </View>
    <View class="min-w-0 flex-1 gap-0.5 py-0.5 pr-0.5">
      <View class="min-h-9">
        <If when={props.title !== undefined} else={<SidebarSkeletonBlock class="mt-0.5 h-3.5 w-4/5" />}>
          <Text class="line-clamp-2 text-(length:--text-cover-title) font-medium leading-[18px] text-foreground">{props.title}</Text>
        </If>
      </View>
      {props.children}
    </View>
  </>;
  return (
    <If when={!!props.onPress} else={<View class={frame} style={style}>{content()}</View>}>
      <BaseButton
        accessibilityLabel={`打开 ${props.title}`}
        accessibilityDescription={props.accessibilityDescription}
        class={`${frame} hover:ring-foreground/20 hover:bg-card-elevated active:bg-muted ${FOCUS_CLASS} ${colorMotion}`}
        style={style}
        onPress={props.onPress}
      >
        {content()}
      </BaseButton>
    </If>
  );
}

export function SidebarSkeletonBlock(props: { class: string }) {
  return <View class={`shrink-0 rounded-md bg-muted ${skeletonMotion} ${props.class}`} />;
}
