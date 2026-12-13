import { Text, View } from "nsh";
import type { VideoDescriptionSpan } from "rlive-native";
import { Button, Icon } from "../ui";
import { colorMotion } from "../ui/motion";
import { findVideoTimes } from "./videoCommentTime";

function TimeSpan(props: { label: string; seconds: number; onSeek: (seconds: number) => void }) {
  return (
    <Button
      testID={`video-description-seek-${props.seconds}`}
      variant="ghost"
      size="sm"
      accessibilityLabel={`跳到 ${props.label}`}
      class={`h-6 gap-0.5 rounded-md px-1 ${colorMotion}`}
      onPress={() => props.onSeek(props.seconds)}
    >
      <Icon name="play" size={12} tone="primary" />
      <Text class="text-xs font-medium tabular-nums text-primary">{props.label}</Text>
    </Button>
  );
}

export function InlineUrl(props: { url: string; testID?: string; onOpenUrl: (url: string) => void }) {
  return (
    <Button
      testID={props.testID ?? `video-description-link-${props.url}`}
      variant="ghost"
      size="sm"
      accessibilityLabel={props.url}
      accessibilityHint="在浏览器中打开"
      class={`h-6 max-w-full gap-0 px-0.5 ${colorMotion}`}
      onPress={() => props.onOpenUrl?.(props.url)}
    >
      <Text class="text-xs text-primary underline underline-offset-2">{props.url}</Text>
    </Button>
  );
}

export function VideoDescriptionBody(props: {
  description: string;
  spans: readonly VideoDescriptionSpan[];
  onSeek: (seconds: number) => void;
  onOpenUrl: (url: string) => void;
}) {
  const parts = props.spans.length
    ? props.spans
    : [{ kind: "text", text: props.description, url: "" }];
  return (
    <View selectable testID="video-description-body" class="flex-col gap-1.5">
      <Each of={parts} key={(span, index) => `${span.kind}:${index}:${span.text}`}>
        {(span, index) => {
          const times = findVideoTimes(span().text);
          if (!times.length) {
            if (span().kind === "link" && /^https:\/\//i.test(span().url)) {
              return <InlineUrl url={span().url} testID={`video-description-link-${index()}`} onOpenUrl={props.onOpenUrl} />;
            }
            return <Text class="text-xs leading-relaxed text-muted-foreground">{span().text}</Text>;
          }
          let cursor = 0;
          const chunks = times.map((time) => {
            const before = span().text.slice(cursor, time.start);
            cursor = time.end;
            return { before, time };
          });
          return (
            <Text class="text-xs leading-relaxed text-muted-foreground" testID={`video-description-line-${index()}`}>
              {chunks.map((chunk, chunkIndex) => <>
                {chunk.before}
                <TimeSpan label={chunk.time.label} seconds={chunk.time.seconds} onSeek={props.onSeek} />
              </>)}
              {span().text.slice(cursor)}
            </Text>
          );
        }}
      </Each>
    </View>
  );
}
