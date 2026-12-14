import { isSiteEnabled, siteLabel } from "../shared/siteId";
import type { AnchorFollowItem } from "./types";

export { isSiteId as isNativeAnchorSite, siteLabel as anchorFollowSiteLabel } from "../shared/siteId";
export {
  followBelongsToGroup as anchorFollowBelongsToGroup,
  followGroupId as anchorFollowGroupId,
} from "../features/follow/followGroups";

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

export function anchorDisplayName(userName: string, roomId: string): string {
  const name = userName.trim();
  if (name) return name;
  const room = roomId.trim();
  return room || "未命名主播";
}

export function anchorFollowDisplayName(item: AnchorFollowItem): string {
  return anchorDisplayName(item.userName, item.roomId);
}

export type AnchorFollowStatusFilter = "all" | "live" | "offline";

/** 缺失的直播状态视为未知。 */
export function anchorFollowLiveStatus(item: AnchorFollowItem): boolean | null {
  return item.liveStatus ?? null;
}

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
  return status === false;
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
      title: siteLabel(item.siteId),
    });
  }
  return options;
}
