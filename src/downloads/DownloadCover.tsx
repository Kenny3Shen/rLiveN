import { computed, Image, linkedSignal, View } from "nsh";
import { Icon } from "../ui";
import { CoverLabels } from "../ui/CoverLabels";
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
      <CoverLabels duration={props.duration && props.duration > 0 ? formatMediaTime(props.duration) : undefined} compact />
    </View>
  );
}
