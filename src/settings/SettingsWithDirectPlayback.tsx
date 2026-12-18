import { computed, signal, View, type JSX } from "nsh";
import { IptvPlayer } from "../iptv/IptvPlayer";
import { directMediaProtocol } from "../iptv/playback";
import type { IptvChannel, IptvPageProps } from "../iptv/types";

const EMPTY_CHANNELS: readonly IptvChannel[] = [];

function directChannel(url: string): IptvChannel {
  return {
    id: "direct",
    name: "直链播放",
    group: "",
    logo: null,
    url,
    protocol: directMediaProtocol(url) ?? "unknown",
    headers: {},
  };
}

export function SettingsWithDirectPlayback(props: {
  settings: (
    onPlayDirect: (url: string) => void,
    isActive: () => boolean,
  ) => JSX.Element;
  mediaPreview: IptvPageProps["mediaPreview"];
  onWindowFillChange?: (filled: boolean) => void;
  onMobilePlayerChange?: (active: boolean) => void;
}) {
  const directUrl = signal<string | null>(null);
  const channel = computed<IptvChannel | null>(() => {
    const url = directUrl();
    return url === null ? null : directChannel(url);
  });
  const isActive = () => channel() === null;

  function playDirect(url: string) {
    const next = url.trim();
    if (next.length === 0) return;
    directUrl.set(next);
    props.onMobilePlayerChange?.(true);
  }

  function closeDirect() {
    directUrl.set(null);
    props.onMobilePlayerChange?.(false);
  }

  return (
    <View
      testID="settings-direct-playback-host"
      class="min-h-0 flex-1 flex-col bg-background"
    >
      <View
        testID="settings-direct-playback-settings"
        class="min-h-0 flex-1 flex-col"
        style={{
          display: channel() === null ? "flex" : "none",
          flex: 1,
          minHeight: 0,
        }}
        accessibilityElementsHidden={channel() !== null}
        importantForAccessibility={channel() !== null ? "no-hide-descendants" : "auto"}
      >
        {props.settings(playDirect, isActive)}
      </View>

      <If when={channel()}>
        {(current) => (
          <IptvPlayer
            mediaPreview={props.mediaPreview}
            channel={current()}
            channels={EMPTY_CHANNELS}
            sourceLabel="直链播放"
            direct
            onSelect={() => undefined}
            onBack={closeDirect}
            onWindowFillChange={props.onWindowFillChange}
          />
        )}
      </If>
    </View>
  );
}
