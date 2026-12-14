import type { AnchorFollowItem, AnchorTagItem } from "rlive-native";

export const ALL_FOLLOW_GROUP_ID = "__all__";
export const UNGROUPED_FOLLOW_GROUP_ID = "__ungrouped__";

export type FollowGroup = AnchorTagItem;

export function followGroupId(
  follow: Pick<AnchorFollowItem, "tagIds">,
  groups: readonly FollowGroup[],
): string {
  const existingIds = new Set(groups.map((group) => group.id));
  return follow.tagIds.find((id) => existingIds.has(id)) ?? UNGROUPED_FOLLOW_GROUP_ID;
}

export function tagIdsForFollowGroup(groupId: string): string[] {
  return groupId === UNGROUPED_FOLLOW_GROUP_ID ? [] : [groupId];
}

export function followBelongsToGroup(
  follow: Pick<AnchorFollowItem, "tagIds">,
  groupId: string,
  groups: readonly FollowGroup[],
): boolean {
  return groupId === ALL_FOLLOW_GROUP_ID || followGroupId(follow, groups) === groupId;
}

export function sortFollowGroups(groups: readonly FollowGroup[]): FollowGroup[] {
  return [...groups].sort((a, b) => a.name.localeCompare(b.name, "zh"));
}
