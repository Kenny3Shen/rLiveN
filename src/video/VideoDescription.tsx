import { Text, View } from "nsh";
import type { VideoDescriptionSpan } from "rlive-native";
import { Button, Icon } from "../ui";
import { InlineLink } from "../ui/InlineLink";
import { colorMotion } from "../ui/motion";
import { videoHttpUrl, videoTextLinks, type VideoTextRun } from "./videoTextLinks";

function descriptionPieces(span: VideoDescriptionSpan): VideoTextRun[] {
  const url = span.kind === "link" ? videoHttpUrl(span.url) : undefined;
  return url ? [{ text: span.text || url, url }] : videoTextLinks(span.text, true);
}

function TimeSpan(props: { label: string; seconds: number; onSeek: (seconds: number) => void }) {
  return (
    <Button
      testID={`video-description-seek-${props.seconds}`}
      variant="ghost"
      size="sm"
      accessibilityLabel={`跳到 ${props.label}`}
      class={`h-6 select-none gap-0.5 rounded-md px-1 ${colorMotion}`}
      onPress={() => props.onSeek(props.seconds)}
    >
      <Icon name="play" size={12} tone="primary" />
      <Text class="select-none text-xs font-medium tabular-nums text-primary">{props.label}</Text>
    </Button>
  );
}

function DescriptionSpan(props: {
  span: VideoDescriptionSpan;
  index: number;
  onSeek: (seconds: number) => void;
  onOpenUrl: (url: string) => void;
}) {
  const pieces = descriptionPieces(props.span);
  return (
    <Text class="text-xs leading-relaxed text-muted-foreground" testID={`video-description-line-${props.index}`}>
      {pieces.map((piece, index) => {
        if (piece.url) {
          return (
            <InlineLink
              url={piece.url}
              label={piece.text}
              testID={props.span.kind === "link" ? `video-description-link-${props.index}` : `video-description-link-${props.index}-${index}`}
              onOpen={props.onOpenUrl}
            />
          );
        }
        if (piece.seconds !== undefined) return <TimeSpan label={piece.text} seconds={piece.seconds} onSeek={props.onSeek} />;
        return piece.text;
      })}
    </Text>
  );
}

export function VideoDescriptionBody(props: {
  description: string;
  spans: readonly VideoDescriptionSpan[];
  onSeek: (seconds: number) => void;
  onOpenUrl: (url: string) => void;
}) {
  const parts = () => props.spans.length
    ? props.spans
    : [{ kind: "text", text: props.description, url: "" }];
  return (
    <View selectable testID="video-description-body" class="flex-col gap-1.5">
      <Each of={parts()} key={(span, index) => `${span.kind}:${index}:${span.text}:${span.url}`}>
        {(span, index) => <DescriptionSpan span={span()} index={index()} onSeek={props.onSeek} onOpenUrl={props.onOpenUrl} />}
      </Each>
    </View>
  );
}
