import { View } from "nsh";
import { collectionColumns } from "../ui";
import { skeletonMotion } from "../ui/motion";
import { followCardFooter, followCardFrame, followCardHeader, followCardHeight } from "./FollowCard";

const items = Array.from({ length: 10 }, (_, index) => index);

export function FollowSkeleton(props: { testID: string; label: string; roundAvatar?: boolean }) {
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label}
      accessibilityLiveRegion="polite"
      class="grid gap-2.5 px-px"
      style={{ gridTemplateColumns: `repeat(${collectionColumns()}, minmax(0, 1fr))` }}
    >
      <Each of={items}>
        {() => (
          <View class={`${followCardFrame} ${skeletonMotion}`} style={{ height: followCardHeight }}>
            <View class={followCardHeader}>
              <View class="h-10 min-w-0 flex-1 flex-row items-center gap-2.5">
                <View class={`size-10 shrink-0 bg-muted ${props.roundAvatar ? "rounded-full" : "rounded-lg"}`} />
                <View class="min-w-0 flex-1 gap-1.5">
                  <View class="h-3.5 w-3/5 rounded-full bg-muted" />
                  <View class="h-3 w-4/5 rounded-full bg-muted" />
                </View>
              </View>
              <View class="size-7 shrink-0 self-center rounded-[9.6px] bg-muted" />
            </View>
            <View class={followCardFooter}>
              <View class="h-5 w-14 rounded-full bg-muted" />
            </View>
          </View>
        )}
      </Each>
    </View>
  );
}
