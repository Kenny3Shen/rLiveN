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
import { filterIptvChannels, getIptvGroupOptions } from "../features/iptv/filterChannels";
import {
  DEFAULT_PLAYLIST_SOURCE,
  type PlaylistSource,
} from "../features/iptv/playlistSource";
import type { IptvChannel, IptvPageProps } from "./types";

const EMPTY_CHANNELS: readonly IptvChannel[] = [];
const EMPTY_AVAILABILITY: ReadonlyMap<string, IptvAvailabilityState> = new Map();

type IptvCheckProgress = {
  completed: number;
  total: number;
};

type IptvCheckResult =
  | { status: "complete"; count: number }
  | { status: "busy" | "empty" | "cancelled" | "failed" };

export type IptvBrowseSession = ReturnType<typeof createIptvBrowseSession>;

function createChannelView() {
  const group = signal("all");
  const availabilityFilter = signal<IptvAvailabilityFilter>("all");
  const position = { channels: 0 };
  function clearFilters() {
    position.channels = 0;
    availabilityFilter.set("all");
  }
  function reset() {
    group.set("all");
    clearFilters();
  }
  return { group, availabilityFilter, position, clearFilters, reset };
}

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
  const browse = createChannelView();
  const search = createChannelView();
  const searching = signal(false);
  const draft = signal("");
  const query = signal("");
  const current = () => searching() ? search : browse;
  const group = () => current().group();
  const availabilityFilter = () => current().availabilityFilter();
  const availability = signal<ReadonlyMap<string, IptvAvailabilityState>>(EMPTY_AVAILABILITY);
  const progress = signal<IptvCheckProgress | null>(null);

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
    batch(() => {
      resetAvailability();
      browse.reset();
      search.reset();
      source.set(next);
    });
    return true;
  }

  function submitSearch(value: string) {
    const next = value.trim();
    batch(() => {
      draft.set(value);
      if (next !== query()) search.clearFilters();
      search.position.channels = 0;
      query.set(next);
    });
  }

  function setGroup(next: string) {
    current().position.channels = 0;
    current().group.set(next);
  }

  function setAvailabilityFilter(next: IptvAvailabilityFilter) {
    current().position.channels = 0;
    current().availabilityFilter.set(next);
  }

  function clearFilters() {
    batch(current().clearFilters);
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

  function createChannelFilters(baseChannels: Accessor<readonly IptvChannel[]>) {
    const groupOptions = computed(() => getIptvGroupOptions(baseChannels()));
    const effectiveGroup = computed(() =>
      group() === "all" || groupOptions().some((option) => option.value === group())
        ? group()
        : "all",
    );
    const matchingChannels = computed(() => {
      if (searching() && !query()) return EMPTY_CHANNELS;
      return filterIptvChannels(baseChannels(), { group: effectiveGroup(), query: searching() ? query() : "" });
    });
    const channels = computed(() => {
      const filter = availabilityFilter();
      const matches = matchingChannels();
      return filter === "all"
        ? matches
        : filterIptvChannelsByAvailability(matches, availability(), filter);
    });
    return { groupOptions, effectiveGroup, matchingChannels, channels };
  }

  return {
    start: () => started.set(true),
    source: () => source(),
    playlistChannels,
    playlistLoading,
    playlistRefreshing,
    playlistFailed,
    searching: () => searching(),
    openSearch: () => searching.set(true),
    closeSearch: () => searching.set(false),
    draft,
    query: () => query(),
    submitSearch,
    availabilityFilter,
    availability: () => availability(),
    progress: () => progress(),
    position: () => current().position,
    selectSource,
    setGroup,
    setAvailabilityFilter,
    clearFilters,
    refreshPlaylist,
    cancelCheck,
    resetAvailability,
    checkChannels,
    createChannelFilters,
  };
}
