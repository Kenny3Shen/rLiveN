import { batch, cleanup, computed, resource, signal, type Accessor } from "nsh";
import {
  availabilityStateFromResult,
  filterIptvChannelsByAvailability,
  getIptvChannelChecks,
  IPTV_AVAILABILITY_BATCH_SIZE,
  iptvCheckIdentity,
  type IptvAvailabilityFilter,
  type IptvAvailabilityState,
} from "../features/iptv/availability";
import { filterIptvChannels, getIptvChannelSummary } from "../features/iptv/filterChannels";
import {
  DEFAULT_PLAYLIST_SOURCE,
  type PlaylistSource,
} from "../features/iptv/playlistSource";
import { iptvPlaybackSupport } from "./playback";
import type { IptvChannel, IptvPageProps } from "./types";

const EMPTY_CHANNELS: readonly IptvChannel[] = [];
const EMPTY_AVAILABILITY: ReadonlyMap<string, IptvAvailabilityState> = new Map();

export type IptvBrowseMode = "all" | "favorites";

type IptvCheckProgress = {
  completed: number;
  total: number;
};

type IptvCheckResult =
  | { status: "complete"; count: number }
  | { status: "busy" | "empty" | "cancelled" | "failed" };

export type IptvBrowseSession = ReturnType<typeof createIptvBrowseSession>;

export function createIptvBrowseSession(
  loadPlaylist: IptvPageProps["loadPlaylist"],
  startImmediately = false,
) {
  const started = signal(startImmediately);
  const source = signal<PlaylistSource>(DEFAULT_PLAYLIST_SOURCE);
  const playlist = resource(
    () => (started() ? source().url : undefined),
    async (sourceUrl, { refetching }) => ({
      sourceUrl,
      channels: await loadPlaylist(sourceUrl, refetching),
    }),
  );
  const query = signal("");
  const group = signal("all");
  const browseMode = signal<IptvBrowseMode>("all");
  const availabilityFilter = signal<IptvAvailabilityFilter>("all");
  const availability = signal<ReadonlyMap<string, IptvAvailabilityState>>(EMPTY_AVAILABILITY);
  const progress = signal<IptvCheckProgress | null>(null);

  let channelOffset = 0;
  let groupOffset = 0;
  let disposed = false;
  let checkGeneration = 0;

  cleanup(() => {
    disposed = true;
    cancelCheck();
  });

  const loadedPlaylist = computed(() => {
    const loaded = playlist();
    return loaded && loaded.sourceUrl === source().url ? loaded : null;
  });
  const playlistChannels = computed<readonly IptvChannel[]>(
    () => loadedPlaylist()?.channels ?? EMPTY_CHANNELS,
  );
  const playlistLoading = computed(() => {
    if (loadedPlaylist()) return false;
    const state = playlist.state();
    return state === "unresolved" || state === "pending";
  });
  const playlistRefreshing = computed(() => playlist.state() === "refreshing");
  const playlistFailed = computed(() => !loadedPlaylist() && playlist.state() === "errored");

  function cancelCheck() {
    checkGeneration += 1;
    if (progress() !== null) {
      availability.update((states) =>
        new Map([...states].filter(([, state]) => state.status !== "checking")),
      );
    }
    progress.set(null);
  }

  function resetAvailability() {
    cancelCheck();
    availability.set(EMPTY_AVAILABILITY);
  }

  function selectSource(next: PlaylistSource) {
    if (next.id === source().id && next.url === source().url) return false;
    channelOffset = 0;
    groupOffset = 0;
    batch(() => {
      resetAvailability();
      browseMode.set("all");
      source.set(next);
      query.set("");
      group.set("all");
      availabilityFilter.set("all");
    });
    return true;
  }

  function selectBrowseMode(next: IptvBrowseMode) {
    cancelCheck();
    channelOffset = 0;
    groupOffset = 0;
    browseMode.set(next);
  }

  function setQuery(next: string) {
    query.set(next);
    channelOffset = 0;
  }

  function setGroup(next: string) {
    group.set(next);
    channelOffset = 0;
  }

  function setAvailabilityFilter(next: IptvAvailabilityFilter) {
    availabilityFilter.set(next);
    channelOffset = 0;
  }

  function clearFilters() {
    batch(() => {
      query.set("");
      group.set("all");
      availabilityFilter.set("all");
    });
    channelOffset = 0;
    groupOffset = 0;
  }

  function refreshPlaylist() {
    if (disposed) return;
    playlist.refetch();
  }

  async function checkChannels(
    channels: readonly IptvChannel[],
    check: IptvPageProps["checkChannels"],
  ): Promise<IptvCheckResult> {
    if (disposed) return { status: "cancelled" };
    if (progress() !== null) return { status: "busy" };
    const checks = getIptvChannelChecks(channels);
    if (checks.length === 0) return { status: "empty" };

    const identities = checks.map(iptvCheckIdentity);
    const previous = availability();
    const run = ++checkGeneration;
    const checking = new Map(previous);
    for (const identity of identities) checking.set(identity, { status: "checking" });
    availability.set(checking);
    progress.set({ completed: 0, total: checks.length });

    try {
      let completed = 0;
      for (let offset = 0; offset < checks.length; offset += IPTV_AVAILABILITY_BATCH_SIZE) {
        if (checkGeneration !== run) return { status: "cancelled" };
        const requests = checks.slice(offset, offset + IPTV_AVAILABILITY_BATCH_SIZE);
        const batchIdentities = identities.slice(offset, offset + IPTV_AVAILABILITY_BATCH_SIZE);
        const results = await check(requests);
        if (checkGeneration !== run) return { status: "cancelled" };

        const updated = new Map(availability());
        for (const identity of batchIdentities) {
          if (updated.get(identity)?.status === "checking") updated.delete(identity);
        }
        results.forEach((result, index) => {
          const identity = batchIdentities[index];
          if (!identity || !result) return;
          updated.set(identity, availabilityStateFromResult(result));
        });
        completed += requests.length;
        batch(() => {
          availability.set(updated);
          progress.set({ completed, total: checks.length });
        });
      }

      if (checkGeneration !== run) return { status: "cancelled" };
      return { status: "complete", count: checks.length };
    } catch {
      if (checkGeneration !== run) return { status: "cancelled" };
      availability.set(previous);
      return { status: "failed" };
    } finally {
      if (checkGeneration === run) progress.set(null);
    }
  }

  function saveChannelOffset(offset: number) {
    channelOffset = Math.max(0, offset);
  }

  function saveGroupOffset(offset: number) {
    groupOffset = offset;
  }

  function createChannelFilters(baseChannels: Accessor<readonly IptvChannel[]>) {
    const summary = computed(() =>
      getIptvChannelSummary(baseChannels(), (channel) => iptvPlaybackSupport(channel).playable),
    );
    const groupOptions = () => summary().groupOptions;
    const effectiveGroup = computed(() =>
      group() === "all" || groupOptions().some((option) => option.value === group())
        ? group()
        : "all",
    );
    const matchingChannels = computed(() =>
      filterIptvChannels(baseChannels(), { group: effectiveGroup(), query: query() }),
    );
    const channels = computed(() => {
      const filter = availabilityFilter();
      const matches = matchingChannels();
      return filter === "all"
        ? matches
        : filterIptvChannelsByAvailability(matches, availability(), filter);
    });
    const hasFilters = computed(
      () => query().trim().length > 0 || effectiveGroup() !== "all" || availabilityFilter() !== "all",
    );
    return { summary, groupOptions, effectiveGroup, matchingChannels, channels, hasFilters };
  }

  return {
    start: () => started.set(true),
    source: () => source(),
    playlistChannels,
    playlistLoading,
    playlistRefreshing,
    playlistFailed,
    query: () => query(),
    browseMode: () => browseMode(),
    availabilityFilter: () => availabilityFilter(),
    availability: () => availability(),
    progress: () => progress(),
    channelOffset: () => channelOffset,
    groupOffset: () => groupOffset,
    selectSource,
    selectBrowseMode,
    setQuery,
    setGroup,
    setAvailabilityFilter,
    clearFilters,
    refreshPlaylist,
    cancelCheck,
    resetAvailability,
    checkChannels,
    saveChannelOffset,
    saveGroupOffset,
    createChannelFilters,
  };
}
