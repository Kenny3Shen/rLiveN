import { View } from "nsh";
import { collectionColumns } from "../ui";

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
          <View class="h-24 animate-pulse gap-3 rounded-[16.8px] bg-card p-3 ring-1 ring-border-subtle motion-reduce:animate-none">
            <View class="flex-row items-center gap-2.5">
              <View class={`size-10 shrink-0 bg-muted ${props.roundAvatar ? "rounded-full" : "rounded-lg"}`} />
              <View class="min-w-0 flex-1 gap-1.5">
                <View class="h-3.5 w-3/5 rounded-full bg-muted" />
                <View class="h-3 w-4/5 rounded-full bg-muted" />
              </View>
              <View class="size-7 shrink-0 rounded-full bg-muted" />
            </View>
            <View class="h-5 w-14 rounded-full bg-muted" />
          </View>
        )}
      </Each>
    </View>
  );
}
