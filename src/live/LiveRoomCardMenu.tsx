import { ContextMenuItem, MenuSeparator, Submenu } from "../ui";
import type {
  LiveRoomCardMenuAction,
  LiveRoomCardMenuEntry,
} from "./liveRoomCardActions";

type SubmenuEntry = Extract<LiveRoomCardMenuEntry, { type: "submenu" }>;

function CardMenuActionItem(props: { action: () => LiveRoomCardMenuAction }) {
  return (
    <ContextMenuItem
      label={props.action().label}
      icon={props.action().icon}
      disabled={props.action().disabled}
      destructive={props.action().destructive}
      onSelect={() => props.action().onSelect()}
    />
  );
}

function CardMenuSubmenu(props: { entry: () => SubmenuEntry }) {
  return (
    <Submenu
      trigger={
        <ContextMenuItem
          label={props.entry().label}
          icon={props.entry().icon}
          submenu
        />
      }
      back={
        <ContextMenuItem label="返回关注选项" icon="arrow-left" />
      }
    >
      <Each of={props.entry().items} key={(item) => item.id}>
        {(item) => <CardMenuActionItem action={item} />}
      </Each>
    </Submenu>
  );
}

export function LiveRoomCardMenu(props: {
  entries: () => LiveRoomCardMenuEntry[];
}) {
  return (
    <Each of={props.entries()} key={(entry) => entry.id}>
      {(entry) => {
        if (entry().type === "separator") return <MenuSeparator />;
        if (entry().type === "submenu") {
          return <CardMenuSubmenu entry={() => entry() as SubmenuEntry} />;
        }
        return <CardMenuActionItem action={() => entry() as LiveRoomCardMenuAction} />;
      }}
    </Each>
  );
}
