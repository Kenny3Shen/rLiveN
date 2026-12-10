import { cleanup, Text, View } from "nsh";
import { Popover, Select } from "nsh/base";
import { Button, Icon } from "../ui";
import type { LiveRoomSession } from "./types";

const POPUP_CLASS =
  "rounded-xl border border-media-controls-foreground/10 bg-media-popover text-media-controls-foreground shadow-lg";
const SELECT_ITEM_CLASS =
  "rounded-lg px-2.5 py-2 text-sm text-media-controls-foreground hover:bg-media-control-hover focus:bg-media-control-hover selected:bg-media-control-hover selected:font-medium";

function PlaybackSelect(props: {
  label: string;
  testID: string;
  accessibilityLabel: string;
  items: { value: string; title: string }[];
  value: string | null;
  disabled: boolean;
  onChoose: (value: string | null) => void;
}) {
  return (
    <View class="flex-row items-center justify-between gap-3">
      <Text class="text-sm font-medium text-media-controls-foreground">{props.label}</Text>
      <Select
        items={props.items}
        value={props.value}
        onChange={({ value }) => props.onChoose(value)}
        disabled={props.disabled}
        accessibilityLabel={props.accessibilityLabel}
        testID={props.testID}
        placement="top"
        align="end"
        offset={4}
        popupClass={`${POPUP_CLASS} min-w-36 p-1`}
        itemClass={SELECT_ITEM_CLASS}
        trigger={
          <View class="h-8 w-36 flex-row items-center gap-1.5 rounded-lg border border-media-controls-foreground/15 px-2.5 hover:bg-media-control-hover focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40">
            <Text class="min-w-0 flex-1 truncate text-sm text-media-controls-foreground">
              {props.items.find((item) => item.value === props.value)?.title ?? "自动"}
            </Text>
            <Icon name="chevron-down" size={14} tone="media" />
          </View>
        }
      />
    </View>
  );
}

export function LivePlaybackSettings(props: {
  session: LiveRoomSession;
  siteLabel: string;
  disabled: boolean;
  onChooseQuality: (value: string | null) => void;
  onChooseSource: (value: string | null) => void;
  onOpenChange?: (open: boolean) => void;
}) {
  let disposed = false;
  let reportedOpen = false;

  const reportOpen = (open: boolean) => {
    if (disposed || reportedOpen === open) return;
    reportedOpen = open;
    props.onOpenChange?.(open);
  };

  cleanup(() => {
    disposed = true;
    if (!reportedOpen) return;
    reportedOpen = false;
    props.onOpenChange?.(false);
  });

  return (
    <Popover
      placement="top"
      align="end"
      offset={6}
      margin={8}
      popupClass={`${POPUP_CLASS} p-2`}
      onOpen={() => reportOpen(true)}
      onClose={() => reportOpen(false)}
      trigger={
        <Button variant="media" size="media" accessibilityLabel="播放设置" testID="live-playback-settings">
          <Icon name="media-settings" size={24} tone="media" />
        </Button>
      }
    >
      <View class="gap-2">
        <If when={props.session.qualities.length > 0}>
          <PlaybackSelect
            label="画质"
            testID="live-quality-select"
            accessibilityLabel={`选择 ${props.siteLabel} 直播画质`}
            items={props.session.qualities.map((quality) => ({ value: quality, title: quality }))}
            value={props.session.selectedQuality}
            disabled={props.disabled}
            onChoose={props.onChooseQuality}
          />
        </If>
        <If when={props.session.sources.length > 1}>
          <PlaybackSelect
            label="线路"
            testID="live-source-select"
            accessibilityLabel={`选择 ${props.siteLabel} 直播线路`}
            items={props.session.sources.map((source) => ({ value: source.id, title: source.label }))}
            value={props.session.selectedSourceId}
            disabled={props.disabled}
            onChoose={props.onChooseSource}
          />
        </If>
      </View>
    </Popover>
  );
}
