import { Clipboard, cleanup, openUrl, signal, type ClipboardWrite, type ImageAsset, type Point } from "nsh";
import { Menu as DesktopMenu, type MenuItem as DesktopMenuItem } from "nsh/desktop";
import { sortFollowGroups, type FollowGroup } from "../features/follow/followGroups";
import { anchorFollowDisplayName } from "../follow/anchorFollowModel";
import type { AnchorFollowApi, AnchorFollowItem } from "../follow/types";
import type { IconName } from "../ui";
import banIcon from "../ui/icons/ban.svg";
import externalLinkIcon from "../ui/icons/external-link.svg";
import folderOpenIcon from "../ui/icons/folder-open.svg";
import followIcon from "../ui/icons/follow.svg";
import hashIcon from "../ui/icons/hash.svg";
import link2Icon from "../ui/icons/link-2.svg";
import listFilterIcon from "../ui/icons/list-filter.svg";
import { normalizePublicRoomUrl } from "./liveModel";
import type { LiveApi, LiveRoomItem, LiveRoomTarget } from "./types";

type CardNotice = { text: string; failed: boolean };

type FollowMenuState = {
  status: "idle" | "loading" | "ready" | "error";
  items: AnchorFollowItem[];
  groups: FollowGroup[];
  groupsUnavailable: boolean;
};

export type LiveRoomCardMenuAction = {
  id: string;
  label: string;
  icon: IconName;
  disabled?: boolean;
  destructive?: boolean;
  onSelect: () => void;
};

export type LiveRoomCardMenuEntry =
  | ({ type: "item" } & LiveRoomCardMenuAction)
  | { type: "separator"; id: string }
  | {
      type: "submenu";
      id: string;
      label: string;
      icon: IconName;
      items: LiveRoomCardMenuAction[];
    };

function roomLink(room: LiveRoomItem | null): string | null {
  return normalizePublicRoomUrl(room?.roomUrl);
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function clipboardNotice(result: ClipboardWrite, label: string): CardNotice {
  switch (result) {
    case "written":
      return { text: `已复制${label}`, failed: false };
    case "requested":
      return {
        text: `复制${label}请求已发送，请确认剪贴板内容。`,
        failed: false,
      };
    case "failed":
      return { text: `复制${label}失败，请手动复制。`, failed: true };
  }
}

function desktopIcon(icon: IconName): ImageAsset {
  switch (icon) {
    case "link-2": return link2Icon;
    case "hash": return hashIcon;
    case "ban": return banIcon;
    case "folder-open": return folderOpenIcon;
    case "list-filter": return listFilterIcon;
    case "external-link": return externalLinkIcon;
    case "follow":
    default: return followIcon;
  }
}

export function createLiveRoomCardActions(options: {
  lookupRoom?: LiveApi["lookupRoom"];
  follows?: AnchorFollowApi;
}) {
  const menuVisible = signal(false);
  const currentNotice = signal<CardNotice | null>(null);
  const followMenu = signal<FollowMenuState>({
    status: "idle",
    items: [],
    groups: [],
    groupsUnavailable: false,
  });

  let disposed = false;
  let generation = 0;
  let openSequence = 0;
  let followLoad: Promise<void> | null = null;

  cleanup(() => {
    disposed = true;
    generation += 1;
    openSequence += 1;
    menuVisible.set(false);
  });

  function isCurrent(token: number): boolean {
    return !disposed && token === generation;
  }

  function setNotice(token: number, notice: CardNotice | null): void {
    if (isCurrent(token)) currentNotice.set(notice);
  }

  function beginAction(): number {
    const token = ++generation;
    currentNotice.set(null);
    return token;
  }

  async function refreshFollows(): Promise<void> {
    const follows = options.follows;
    if (!follows) return;
    if (followLoad) return followLoad;
    followMenu.update((current) => ({ ...current, status: "loading" }));
    followLoad = (async () => {
      let items: AnchorFollowItem[];
      try {
        items = await follows.list();
      } catch {
        if (!disposed) {
          followMenu.set({ status: "error", items: [], groups: [], groupsUnavailable: false });
        }
        return;
      }
      if (disposed) return;

      let groups: FollowGroup[] = [];
      let groupsUnavailable = false;
      try {
        groups = sortFollowGroups(await follows.listTags());
      } catch {
        groupsUnavailable = true;
      }
      if (disposed) return;
      followMenu.set({ status: "ready", items, groups, groupsUnavailable });
    })().finally(() => {
      followLoad = null;
    });
    await followLoad;
  }

  function openMenu(): void {
    menuVisible.set(true);
    currentNotice.set(null);
    void refreshFollows();
  }

  function closeMenu(): void {
    menuVisible.set(false);
  }

  function reset(): void {
    generation += 1;
    openSequence += 1;
    menuVisible.set(false);
    currentNotice.set(null);
  }

  function entries(target: LiveRoomTarget, room: LiveRoomItem): LiveRoomCardMenuEntry[] {
    const result: LiveRoomCardMenuEntry[] = [];
    const canResolveLink = roomLink(room) !== null || options.lookupRoom !== undefined;
    const roomNumber = room.roomId.trim() || target.roomId.trim();

    async function resolveRoom(): Promise<LiveRoomItem | null> {
      if (roomLink(room) !== null) return room;
      if (!options.lookupRoom) return null;
      try {
        return await options.lookupRoom(target);
      } catch {
        return null;
      }
    }

    async function copyText(token: number, value: string, label: string): Promise<void> {
      try {
        const clipboard = await Clipboard.writeText(value);
        if (isCurrent(token)) currentNotice.set(clipboardNotice(clipboard, label));
      } catch {
        setNotice(token, {
          text: `复制${label}失败，请手动复制。`,
          failed: true,
        });
      }
    }

    async function copyRoomLink(): Promise<void> {
      const token = beginAction();
      const url = roomLink(await resolveRoom());
      if (!isCurrent(token)) return;
      if (!url) {
        setNotice(token, {
          text: "获取房间链接失败，请稍后重试。",
          failed: true,
        });
        return;
      }
      await copyText(token, url, "房间链接");
    }

    async function copyRoomNumber(): Promise<void> {
      const token = beginAction();
      await copyText(token, roomNumber, "房间号");
    }

    async function addFollow(groupId: string | null): Promise<void> {
      const token = beginAction();
      const follows = options.follows;
      if (!follows) {
        setNotice(token, {
          text: "无法获取主播信息，关注操作暂不可用。",
          failed: true,
        });
        return;
      }

      try {
        const canonical = await resolveRoom();
        if (!isCurrent(token)) return;
        const roomId = canonical?.roomId.trim();
        if (!canonical || !roomId) {
          setNotice(token, {
            text: "无法获取有效主播信息，关注失败。",
            failed: true,
          });
          return;
        }
        const userName = canonical.userName.trim() || "主播";
        const face = canonical.userAvatar?.trim() || null;
        await follows.add(target.siteId, roomId, userName, face, groupId);
        if (!isCurrent(token)) return;
        currentNotice.set({ text: "已关注主播", failed: false });
      } catch {
        setNotice(token, {
          text: "关注操作失败，请检查网络后重试。",
          failed: true,
        });
      }
    }

    async function removeFollow(item: AnchorFollowItem): Promise<void> {
      const token = beginAction();
      const follows = options.follows;
      if (!follows) return;
      try {
        await follows.remove(item.siteId, item.roomId);
        if (!isCurrent(token)) return;
        currentNotice.set({
          text: `已取消关注 ${anchorFollowDisplayName(item)}`,
          failed: false,
        });
      } catch {
        setNotice(token, {
          text: "取消关注失败，请稍后重试。",
          failed: true,
        });
      }
    }

    async function openInBrowser(): Promise<void> {
      const token = beginAction();
      const url = roomLink(await resolveRoom());
      if (!isCurrent(token)) return;
      if (!url) {
        setNotice(token, {
          text: "获取房间链接失败，请稍后重试。",
          failed: true,
        });
        return;
      }
      if (!isHttpsUrl(url)) {
        setNotice(token, {
          text: "仅支持使用 HTTPS 房间链接打开浏览器。",
          failed: true,
        });
        return;
      }

      try {
        const result = await openUrl(url);
        if (!isCurrent(token)) return;
        setNotice(
          token,
          result.opened
            ? { text: "已在浏览器中打开", failed: false }
            : { text: "无法在浏览器中打开，请稍后重试。", failed: true },
        );
      } catch {
        setNotice(token, {
          text: "无法在浏览器中打开，请稍后重试。",
          failed: true,
        });
      }
    }

    result.push(
      {
        type: "item",
        id: "copy-link",
        label: "复制房间链接",
        icon: "link-2",
        disabled: !canResolveLink,
        onSelect: () => void copyRoomLink(),
      },
      {
        type: "item",
        id: "copy-number",
        label: "复制房间号",
        icon: "hash",
        disabled: roomNumber.length === 0,
        onSelect: () => void copyRoomNumber(),
      },
    );

    const followState = followMenu();
    if (options.follows) {
      if (followState.status === "error") {
        result.push(
          { type: "separator", id: "follow-start" },
          {
            type: "item",
            id: "follow-unavailable",
            label: "无法读取已有关注",
            icon: "follow",
            disabled: true,
            onSelect: () => {},
          },
        );
      } else if (followState.status === "ready") {
        const current = followState.items.find(
          (item) => item.siteId === target.siteId && item.roomId === target.roomId,
        );
        result.push({ type: "separator", id: "follow-start" });
        if (current) {
          result.push({
            type: "item",
            id: "unfollow",
            label: "取消关注",
            icon: "ban",
            destructive: true,
            onSelect: () => void removeFollow(current),
          });
        } else {
          const groupItems: LiveRoomCardMenuAction[] = followState.groups.map((group) => ({
            id: `group-${group.id}`,
            label: group.name,
            icon: "folder-open",
            onSelect: () => void addFollow(group.id),
          }));
          groupItems.push({
            id: "group-none",
            label: followState.groupsUnavailable ? "关注到未分组" : "未分组",
            icon: "list-filter",
            onSelect: () => void addFollow(null),
          });
          result.push({
            type: "submenu",
            id: "follow",
            label: "关注主播",
            icon: "follow",
            items: groupItems,
          });
        }
      } else if (followState.status === "loading") {
        result.push(
          { type: "separator", id: "follow-start" },
          {
            type: "item",
            id: "follow-loading",
            label: "正在读取关注信息",
            icon: "follow",
            disabled: true,
            onSelect: () => {},
          },
        );
      }
    }

    result.push(
      { type: "separator", id: "browser-start" },
      {
        type: "item",
        id: "open-browser",
        label: "在浏览器中打开",
        icon: "external-link",
        disabled: !canResolveLink,
        onSelect: () => void openInBrowser(),
      },
    );
    return result;
  }

  function desktopItems(target: LiveRoomTarget, room: LiveRoomItem): DesktopMenuItem[] {
    return entries(target, room).map((entry): DesktopMenuItem => {
      if (entry.type === "separator") return { type: "separator" };
      if (entry.type === "submenu") {
        return {
          label: entry.label,
          icon: desktopIcon(entry.icon),
          submenu: entry.items.map((item) => ({
            label: item.label,
            icon: desktopIcon(item.icon),
            disabled: item.disabled,
            destructive: item.destructive,
            onSelect: item.onSelect,
          })),
        };
      }
      return {
        label: entry.label,
        icon: desktopIcon(entry.icon),
        disabled: entry.disabled,
        destructive: entry.destructive,
        onSelect: entry.onSelect,
      };
    });
  }

  async function showDesktopMenu(
    token: number,
    target: LiveRoomTarget,
    room: LiveRoomItem,
    point: Point,
  ): Promise<void> {
    try {
      await refreshFollows();
      if (disposed || token !== openSequence) return;
      await DesktopMenu.popup(desktopItems(target, room), point);
    } catch {
      if (!disposed && token === openSequence) {
        currentNotice.set({ text: "无法打开房间操作菜单，请重试。", failed: true });
      }
    } finally {
      if (!disposed && token === openSequence) menuVisible.set(false);
    }
  }

  function open(target: LiveRoomTarget, room: LiveRoomItem, point: Point): void {
    if (disposed) return;
    const token = ++openSequence;
    menuVisible.set(true);
    currentNotice.set(null);
    void showDesktopMenu(token, target, room, point);
  }

  return {
    open,
    openMenu,
    closeMenu,
    menuOpen: () => menuVisible(),
    entries,
    reset,
    notice: () => currentNotice(),
  };
}
