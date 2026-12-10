import type { LiveSiteId } from "../live/types";
import {
  followBelongsToGroup,
  followGroupId,
  type FollowGroup,
} from "../features/follow/followGroups";
import { isSiteEnabled } from "../shared/siteId";
import type { AnchorFollowItem } from "./types";

const SITE_LABELS: Record<string, string> = {
  acfun: "AcFun",
  bilibili: "B站",
  douyin: "抖音",
  douyu: "斗鱼",
  huya: "虎牙",
  twitch: "Twitch",
  youtube: "YouTube",
};

const NATIVE_ANCHOR_SITE_IDS = [
  "twitch",
  "youtube",
  "douyu",
  "huya",
  "douyin",
  "acfun",
  "bilibili",
] as const;
const NATIVE_ANCHOR_SITE_SET = new Set<string>(NATIVE_ANCHOR_SITE_IDS);

export function isNativeAnchorSite(siteId: string): siteId is LiveSiteId {
  return NATIVE_ANCHOR_SITE_SET.has(siteId);
}

/** 与旧版关注页一致：未知平台和已停用平台都不显示在主播列表。 */
export function visibleAnchorFollows(
  items: readonly AnchorFollowItem[],
  disabledSiteIds: unknown,
): AnchorFollowItem[] {
  return items.filter((item) => isSiteEnabled(item.siteId, disabledSiteIds));
}

export function anchorFollowKey(
  item: Pick<AnchorFollowItem, "siteId" | "roomId">,
): string {
  return `${item.siteId}\u0000${item.roomId}`;
}

export function anchorFollowSiteLabel(siteId: string): string {
  return SITE_LABELS[siteId] ?? siteId;
}

export function anchorDisplayName(userName: string, roomId: string): string {
  const name = userName.trim();
  if (name) return name;
  const room = roomId.trim();
  return room || "未命名主播";
}

export function anchorFollowDisplayName(item: AnchorFollowItem): string {
  return anchorDisplayName(item.userName, item.roomId);
}

/** 关注侧栏与关注页共用 tagIds 到分组 id 的换算。 */
export function anchorFollowGroupId(
  item: Pick<AnchorFollowItem, "tagIds">,
  groups: readonly FollowGroup[],
): string {
  return followGroupId({ tag_ids: item.tagIds }, groups);
}

export function anchorFollowBelongsToGroup(
  item: Pick<AnchorFollowItem, "tagIds">,
  groupID: string,
  groups: readonly FollowGroup[],
): boolean {
  return followBelongsToGroup({ tag_ids: item.tagIds }, groupID, groups);
}

export type AnchorFollowStatusFilter = "all" | "live" | "offline" | "unknown";

/** 读取上次记录中的直播状态；缺失或非布尔值一律视为未知。 */
export function anchorFollowLiveStatus(item: AnchorFollowItem): boolean | null {
  return item.liveStatus ?? null;
}

export function anchorFollowStatusLabel(status: boolean | null): string {
  if (status === true) return "上次记录：在播";
  if (status === false) return "上次记录：未在播";
  return "上次记录：未知";
}

/** 房间侧栏空间有限，状态角标使用旧版短文案。 */
export function anchorFollowShortStatusLabel(status: boolean | null): string {
  if (status === true) return "直播中";
  if (status === false) return "未开播";
  return "状态未知";
}

export function anchorFollowMatchesStatus(
  item: AnchorFollowItem,
  filter: AnchorFollowStatusFilter,
): boolean {
  if (filter === "all") return true;
  const status = anchorFollowLiveStatus(item);
  if (filter === "live") return status === true;
  if (filter === "offline") return status === false;
  return status === null;
}

/** 与旧版房间关注侧栏一致：在播、未播、未知依次排列，同状态按名称排序。 */
export function sortAnchorFollowsByStatus(
  items: readonly AnchorFollowItem[],
): AnchorFollowItem[] {
  return [...items].sort((a, b) => {
    const rank = (item: AnchorFollowItem) =>
      item.liveStatus === true ? 0 : item.liveStatus === false ? 1 : 2;
    const statusDifference = rank(a) - rank(b);
    if (statusDifference !== 0) return statusDifference;
    return anchorFollowDisplayName(a).localeCompare(
      anchorFollowDisplayName(b),
      "zh",
    );
  });
}

/** 按列表出现顺序返回仍可见的平台，已停用平台不会进入筛选项。 */
export function anchorFollowPlatformOptions(
  items: readonly AnchorFollowItem[],
): { value: string; title: string }[] {
  const seen = new Set<string>();
  const options: { value: string; title: string }[] = [];
  for (const item of items) {
    if (seen.has(item.siteId)) continue;
    seen.add(item.siteId);
    options.push({
      value: item.siteId,
      title: anchorFollowSiteLabel(item.siteId),
    });
  }
  return options;
}
