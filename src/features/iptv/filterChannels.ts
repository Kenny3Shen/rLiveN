import type { IptvChannel } from "./types";

export type IptvGroupOption = {
  value: string;
  count: number;
};

export type IptvChannelFilter = {
  group: string;
  query: string;
};

export type IptvChannelSummary = {
  groupOptions: IptvGroupOption[];
  playableCount: number;
  headerCount: number;
};

type ChannelMetadata = {
  name: string;
  group: string;
  normalizedName?: string;
  groups: readonly string[];
  normalizedGroups: readonly string[];
};

const metadataCache = new WeakMap<IptvChannel, ChannelMetadata>();

function normalize(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().trim();
}

function searchTerms(query: string): string[] {
  return [...new Set(normalize(query).split(/\s+/).filter(Boolean))];
}

function channelMetadata(channel: IptvChannel): ChannelMetadata {
  const cached = metadataCache.get(channel);
  if (cached?.name === channel.name && cached.group === channel.group) return cached;
  const labels = channel.group
    .split(";")
    .map((label) => label.trim())
    .filter(Boolean);
  if (labels.length === 0) labels.push("未分组");

  const unique = new Map<string, string>();
  for (const label of labels) {
    unique.set(normalize(label), label);
  }
  const metadata = {
    name: channel.name,
    group: channel.group,
    groups: [...unique.values()],
    normalizedGroups: [...unique.keys()],
  };
  metadataCache.set(channel, metadata);
  return metadata;
}

function termScore(name: string, groups: readonly string[], term: string): number | null {
  if (name === term) return 0;
  if (name.startsWith(term)) return 1;
  if (groups.some((group) => group === term)) return 2;
  if (groups.some((group) => group.startsWith(term))) return 3;
  if (name.includes(term)) return 4;
  if (groups.some((group) => group.includes(term))) return 5;
  return null;
}

function countChannelGroups(metadata: ChannelMetadata, counts: Map<string, IptvGroupOption>) {
  for (let index = 0; index < metadata.groups.length; index++) {
    const key = metadata.normalizedGroups[index];
    const current = counts.get(key);
    if (current) {
      current.count += 1;
    } else {
      counts.set(key, { value: metadata.groups[index], count: 1 });
    }
  }
}

function sortedGroupOptions(counts: Map<string, IptvGroupOption>): IptvGroupOption[] {
  return [...counts.values()].sort((a, b) => {
    const countDifference = b.count - a.count;
    return countDifference !== 0 ? countDifference : a.value.localeCompare(b.value, "zh-Hans-CN");
  });
}

export function getIptvChannelSummary(
  channels: readonly IptvChannel[],
  isPlayable: (channel: IptvChannel) => boolean,
): IptvChannelSummary {
  const counts = new Map<string, IptvGroupOption>();
  let playableCount = 0;
  let headerCount = 0;
  for (const channel of channels) {
    countChannelGroups(channelMetadata(channel), counts);
    if (isPlayable(channel)) playableCount += 1;
    if (Object.values(channel.headers ?? {}).some((value) => value.trim().length > 0)) {
      headerCount += 1;
    }
  }
  return { groupOptions: sortedGroupOptions(counts), playableCount, headerCount };
}

/**
 * 把每个以空白分隔的关键字与频道名或分组匹配。精确与前缀匹配排在宽松子串
 * 匹配之前；空搜索保留上游播放列表精心编排的顺序。
 */
export function filterIptvChannels(
  channels: readonly IptvChannel[],
  { group, query }: IptvChannelFilter,
): readonly IptvChannel[] {
  const terms = searchTerms(query);
  if (group === "all" && terms.length === 0) return channels;
  const normalizedGroup = normalize(group);
  if (terms.length === 0) {
    return channels.filter((channel) =>
      channelMetadata(channel).normalizedGroups.includes(normalizedGroup),
    );
  }
  const matches: { channel: IptvChannel; score: number; index: number }[] = [];

  channels.forEach((channel, index) => {
    const metadata = channelMetadata(channel);
    const groups = metadata.normalizedGroups;
    if (group !== "all" && !groups.includes(normalizedGroup)) return;

    const name = metadata.normalizedName ??= normalize(channel.name);
    let score = 0;
    for (const term of terms) {
      const matchScore = termScore(name, groups, term);
      if (matchScore === null) return;
      score += matchScore;
    }
    matches.push({ channel, score, index });
  });

  matches.sort((a, b) => a.score - b.score || a.index - b.index);
  return matches.map(({ channel }) => channel);
}
