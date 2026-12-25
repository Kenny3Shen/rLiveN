import type { JSX } from "nsh";
import { ContextMenu, ContextMenuItem, MenuSeparator, Submenu } from "../ui";
import type { anchorRecordingMenu } from "../recording/anchorRecordingMenu";
import { UNGROUPED_FOLLOW_GROUP_ID, type FollowGroup } from "../features/follow/followGroups";

type AnchorAction = ReturnType<typeof anchorRecordingMenu>[number];

export function AnchorActions(props: {
  trigger: JSX.Element;
  recording: () => AnchorAction[];
  groups: () => readonly FollowGroup[];
  groupID: () => string;
  busy: () => boolean;
  grabberAccessibilityLabel?: string;
  onOpen: () => void;
  onMove: (groupID: string) => void;
  onRemove: () => void;
}) {
  return (
    <ContextMenu
      trigger={props.trigger}
      grabberAccessibilityLabel={props.grabberAccessibilityLabel ?? "主播关注操作"}
      onOpenChange={({ open }) => { if (open) props.onOpen(); }}
    >
      <Each of={props.recording()} key={(action) => action.label}>
        {(action) => (
          <ContextMenuItem
            label={action().label}
            icon={action().icon}
            testID={`anchor-action-${action().label}`}
            disabled={action().disabled}
            checked={action().checked}
            onSelect={() => action().onSelect()}
          />
        )}
      </Each>
      <If when={props.recording().length}><MenuSeparator /></If>
      <Submenu
        trigger={<ContextMenuItem label="移至分组" icon="folder-open" submenu disabled={props.busy()} testID="anchor-action-move" />}
        back={<ContextMenuItem label="返回关注操作" icon="arrow-left" testID="anchor-action-back" />}
      >
        <Each of={[...props.groups(), { id: UNGROUPED_FOLLOW_GROUP_ID, name: "未分组" }]} key={(group) => group.id}>
          {(group) => (
            <ContextMenuItem
              label={group().name}
              icon={group().id === UNGROUPED_FOLLOW_GROUP_ID ? "list-filter" : "folder-open"}
              testID={`anchor-action-group-${group().id}`}
              checked={props.groupID() === group().id}
              disabled={props.busy() || props.groupID() === group().id}
              onSelect={() => props.onMove(group().id)}
            />
          )}
        </Each>
      </Submenu>
      <MenuSeparator />
      <ContextMenuItem label="取消关注" icon="ban" destructive testID="anchor-action-unfollow" disabled={props.busy()} onSelect={props.onRemove} />
    </ContextMenu>
  );
}
