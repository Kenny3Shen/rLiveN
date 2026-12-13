import { Text, View } from "nsh";
import type { VideoDescriptionSpan } from "rlive-native";
import { Button, Icon } from "../ui";
import { InlineLink } from "../ui/InlineLink";
import { colorMotion } from "../ui/motion";
import { findVideoTimes } from "./videoCommentTime";
import { videoHttpUrl, videoTextLinks } from "./videoTextLinks";

type DescriptionPiece =
  | { kind: "text"; text: string }
  | { kind: "link"; text: string; url: string }
  | { kind: "time"; label: string; seconds: number };

function descriptionPieces(span: VideoDescriptionSpan): DescriptionPiece[] {
  const url = span.kind === "link" ? videoHttpUrl(span.url) : undefined;
  if (url) return [{ kind: "link", text: span.text || url, url }];
  const pieces: DescriptionPiece[] = [];
  for (const run of videoTextLinks(span.text)) {
    if (run.url) {
      pieces.push({ kind: "link", text: run.text, url: run.url });
      continue;
    }
    let cursor = 0;
    for (const time of findVideoTimes(run.text)) {
      if (time.start > cursor) pieces.push({ kind: "text", text: run.text.slice(cursor, time.start) });
      pieces.push({ kind: "time", label: time.label, seconds: time.seconds });
      cursor = time.end;
    }
    if (cursor < run.text.length) pieces.push({ kind: "text", text: run.text.slice(cursor) });
  }
  return pieces;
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
        if (piece.kind === "link") {
          return (
            <InlineLink
              url={piece.url}
              label={piece.text}
              testID={props.span.kind === "link" ? `video-description-link-${props.index}` : `video-description-link-${props.index}-${index}`}
              onOpen={props.onOpenUrl}
            />
          );
        }
        if (piece.kind === "time") return <TimeSpan label={piece.label} seconds={piece.seconds} onSeek={props.onSeek} />;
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
