import { computed, Image, linkedSignal, Text, View } from "nsh";
import { Icon } from "../ui";
import { formatMediaTime } from "../ui/MediaTimeline";

export function DownloadCover(props: {
  cover?: string | null;
  duration?: number | null;
  preview?: boolean;
  testID?: string;
}) {
  const url = computed(() => props.cover?.trim() ?? "");
  const source = linkedSignal(() => {
    const value = url();
    if (value.startsWith("//")) return `https:${value}`;
    return /^https?:\/\//i.test(value) ? value : undefined;
  });
  return (
    <View
      testID={props.testID}
      class={`relative aspect-video ${props.preview ? "w-24" : "w-32"} shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted ring-1 ring-border-subtle`}
    >
      <If when={source()} else={<Icon name="video" size={props.preview ? 20 : 24} tone="muted" />}>
        {(src) => (
          <Image src={src()} accessibilityElementsHidden class="size-full object-cover" onError={() => source.set(undefined)} />
        )}
      </If>
      <If when={(props.duration ?? 0) > 0}>
        <View class="absolute bottom-1 right-1 rounded-sm bg-media-stage/80 px-1.5 py-0.5">
          <Text class="text-xs font-medium tabular-nums text-media-controls-foreground">
            {formatMediaTime(props.duration ?? 0)}
          </Text>
        </View>
      </If>
    </View>
  );
}
