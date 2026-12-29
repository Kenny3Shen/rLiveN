import { host, mount, platform, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { PlaybackClock } from "../player/SeekablePlayer";
import { DEFAULT_DANMAKU_APPEARANCE } from "../settings/danmakuAppearance";
import { VideoOverlays } from "./VideoOverlays";
import { VideoPage } from "./VideoPage";
import { VideoPlayback } from "./VideoPlayback";
import { readCaptionCues } from "./videoCaptions";
import { createVideoFavorites, VideoFavorites } from "./videoFavorites";

function CaptionClockEntry() {
  const clock = signal<PlaybackClock>({ position: 1.5, duration: 120, rate: 1, advanced: false, running: false, seeking: false });
  const primary = readCaptionCues("WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n主字幕");
  const secondary = readCaptionCues("WEBVTT\n\n00:00:02.000 --> 00:00:06.000\nEnglish line");
  return (
    <View class="flex-1">
      <VideoOverlays clock={clock} danmaku={[]} appearance={DEFAULT_DANMAKU_APPEARANCE} captions={primary} secondaryCaptions={secondary} />
      <View class="flex-row gap-4">
        <Text onPress={() => clock.update((value) => ({ ...value, advanced: true }))}>开始播放</Text>
        <Text onPress={() => clock.update((value) => ({ ...value, position: 2.5 }))}>推进至两轨重叠</Text>
        <Text onPress={() => clock.update((value) => ({ ...value, position: 4.5 }))}>推进至主字幕结束</Text>
        <Text onPress={() => clock.update((value) => ({ ...value, seeking: true }))}>开始跳转</Text>
      </View>
    </View>
  );
}

function TestEntry() {
  if (host.params?.captionClock) return <CaptionClockEntry />;
  if (host.params?.catalog) return <VideoPage entry={null} onWindowFillChange={() => {}} />;
  const favorites = createVideoFavorites();
  return (
    <VideoFavorites.Provider value={favorites}>
      <VideoPlayback
        route={{ kind: "ugc", id: "BV1test" }}
        onBack={() => {}}
        onHome={() => {}}
        onOpen={() => {}}
        onWindowFillChange={() => {}}
      />
    </VideoFavorites.Provider>
  );
}

mount(() => platform.desktop && host.params?.catalog ? <Window id="main">{TestEntry}</Window> : <TestEntry />);
