import { Text, type JSX } from "nsh";
import { ContextMenu, Icon, MenuItem, MenuSeparator, Submenu } from "../ui";
import type { anchorRecordingMenu } from "../recording/anchorRecordingMenu";
import { UNGROUPED_FOLLOW_GROUP_ID, type FollowGroup } from "../features/follow/followGroups";

type AnchorAction = ReturnType<typeof anchorRecordingMenu>[number];

export function AnchorActions(props: {
  trigger: JSX.Element;
  recording: () => AnchorAction[];
  groups: () => readonly FollowGroup[];
  groupID: () => string;
  busy: () => boolean;
  onOpen: () => void;
  onMove: (groupID: string) => void;
  onRemove: () => void;
}) {
  return (
    <ContextMenu
      presentation="sheet"
      trigger={props.trigger}
      grabber
      grabberAccessibilityLabel="主播关注操作"
      popupClass="rounded-b-none pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
      onOpenChange={({ open }) => { if (open) props.onOpen(); }}
    >
      <Each of={props.recording()} key={(action) => action.label}>
        {(action) => (
          <MenuItem disabled={action().disabled} checked={action().checked} onSelect={() => action().onSelect()}>
            <Text class="text-popover-foreground">{action().label}</Text>
          </MenuItem>
        )}
      </Each>
      <If when={props.recording().length}><MenuSeparator /></If>
      <Submenu
        trigger={<MenuItem disabled={props.busy()}>
          <Text class="flex-1 text-popover-foreground">移至分组</Text>
          <Icon name="chevron-right" size={16} />
        </MenuItem>}
        back={<MenuItem><Icon name="arrow-left" size={16} /><Text class="text-popover-foreground">返回关注操作</Text></MenuItem>}
      >
        <Each of={[...props.groups(), { id: UNGROUPED_FOLLOW_GROUP_ID, name: "未分组" }]} key={(group) => group.id}>
          {(group) => (
            <MenuItem
              checked={props.groupID() === group().id}
              disabled={props.busy() || props.groupID() === group().id}
              onSelect={() => props.onMove(group().id)}
            >
              <Text class="text-popover-foreground">{group().name}</Text>
            </MenuItem>
          )}
        </Each>
      </Submenu>
      <MenuSeparator />
      <MenuItem destructive disabled={props.busy()} onSelect={props.onRemove}>
        <Text class="text-destructive">取消关注</Text>
      </MenuItem>
    </ContextMenu>
  );
}
