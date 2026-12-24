import { Text, View, type ContextMenuEvent, type JSX } from "nsh";
import { Button, collectionListClass, collectionListPaddingRight, IconButton } from "../ui";
import { colorMotion, spinMotion } from "../ui/motion";

const cardRadius = "rounded-[16.8px]";

export const followCardHeight = 96;
export const followCardListClass = `-mt-px ${collectionListClass}`;
export const followCardListContentStyle = {
  gap: 10,
  paddingLeft: 1,
  paddingRight: collectionListPaddingRight,
  paddingTop: 1,
  paddingBottom: 1,
} as const;
export const followCardFrame = `relative min-w-0 shrink-0 gap-2 ${cardRadius} bg-card p-3 ring-1 ring-border-subtle`;
export const followCardHeader = "h-11 min-w-0 shrink-0 flex-row gap-2.5";
export const followCardFooter = "h-5 min-w-0 shrink-0 flex-row items-center gap-1.5";
export const followCardGroupTrigger = `rounded-md hover:bg-muted active:bg-muted aria-expanded:bg-muted focus-visible:ring-2 focus-visible:ring-ring ${colorMotion}`;

export function FollowCard(props: {
  kind: "anchor" | "iptv";
  itemID: string;
  avatar: JSX.Element;
  name: string;
  detail: string;
  live?: boolean;
  openDisabled: boolean;
  openLabel: string;
  openHint?: string;
  removeDisabled: boolean;
  removeLabel: string;
  removing: boolean;
  onOpen: () => void;
  onRemove: () => void;
  onContextMenu?: (event: ContextMenuEvent) => void;
  children: JSX.Element;
}) {
  const controlID = (action: string) => `${props.kind}-follow-${action}:${props.itemID}`;

  return (
    <View
      testID={controlID("card")}
      class={`${followCardFrame} ${colorMotion} hover:bg-card-elevated hover:ring-foreground/20`}
      style={{ height: followCardHeight }}
    >
      <If when={props.live}>
        <View class="pointer-events-none absolute inset-y-3 left-0 w-0.5 rounded-r-full bg-success" />
      </If>
      <Button
        variant="card"
        class={`absolute inset-0 ${cardRadius} p-0 active:bg-foreground/10`}
        testID={controlID("open")}
        disabled={props.openDisabled}
        accessibilityLabel={props.openLabel}
        accessibilityHint={props.openHint}
        onPress={props.onOpen}
        onContextMenu={props.onContextMenu}
      />

      <View class={followCardHeader} style={{ pointerEvents: "box-none" }}>
        <View class={`pointer-events-none h-10 min-w-0 flex-1 flex-row items-center gap-2.5 ${props.openDisabled ? "opacity-40" : ""}`}>
          {props.avatar}
          <View class="min-w-0 flex-1 gap-0.5">
            <Text class="truncate text-sm font-medium leading-snug text-card-foreground">{props.name}</Text>
            <Text class="truncate text-xs font-normal leading-4 text-muted-foreground">{props.detail}</Text>
          </View>
        </View>
        <IconButton
          icon={props.removing ? "loader-circle" : "trash"}
          size="iconXs"
          class="group/follow-remove size-7 self-center rounded-[9.6px] hover:bg-destructive/10 active:bg-destructive/10"
          iconClass={props.removing ? spinMotion : props.removeDisabled ? undefined : "group-hover/follow-remove:tint-destructive"}
          disabled={props.removeDisabled}
          label={props.removeLabel}
          testID={controlID("remove")}
          onPress={props.onRemove}
        />
      </View>

      <View class={followCardFooter} style={{ pointerEvents: "box-none" }}>
        {props.children}
      </View>
    </View>
  );
}
