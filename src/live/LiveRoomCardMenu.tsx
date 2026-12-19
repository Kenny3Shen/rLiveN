import { Text } from "nsh";
import { Icon, MenuItem, MenuSeparator, Submenu } from "../ui";
import type {
  LiveRoomCardMenuAction,
  LiveRoomCardMenuEntry,
} from "./liveRoomCardActions";

type SubmenuEntry = Extract<LiveRoomCardMenuEntry, { type: "submenu" }>;

function CardMenuActionItem(props: { action: () => LiveRoomCardMenuAction }) {
  return (
    <MenuItem
      disabled={props.action().disabled}
      destructive={props.action().destructive}
      onSelect={() => props.action().onSelect()}
    >
      <Icon
        name={props.action().icon}
        size={16}
        tone={props.action().destructive ? "destructive" : "popover"}
      />
      <Text class={props.action().destructive ? "text-destructive" : "text-popover-foreground"}>
        {props.action().label}
      </Text>
    </MenuItem>
  );
}

function CardMenuSubmenu(props: { entry: () => SubmenuEntry }) {
  return (
    <Submenu
      trigger={
        <MenuItem>
          <Icon name={props.entry().icon} size={16} tone="popover" />
          <Text class="min-w-0 flex-1 text-popover-foreground">{props.entry().label}</Text>
          <Icon name="chevron-right" size={14} tone="popover" />
        </MenuItem>
      }
      back={
        <MenuItem>
          <Icon name="arrow-left" size={16} tone="popover" />
          <Text class="text-popover-foreground">返回关注选项</Text>
        </MenuItem>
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
