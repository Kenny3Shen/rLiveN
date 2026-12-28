import { host, mount, platform } from "nsh";
import { Window } from "nsh/desktop";
import { VideoPage } from "./VideoPage";
import { VideoPlayback } from "./VideoPlayback";
import { createVideoFavorites, VideoFavorites } from "./videoFavorites";

function TestEntry() {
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
