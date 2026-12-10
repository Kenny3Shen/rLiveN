import { Clipboard, cleanup, openUrl, signal, type ClipboardWrite, type Point } from "nsh";
import { Menu as DesktopMenu, type MenuItem as DesktopMenuItem } from "nsh/desktop";
import { sortFollowGroups, type FollowGroup } from "../features/follow/followGroups";
import { anchorFollowDisplayName } from "../follow/anchorFollowModel";
import type { AnchorFollowApi, AnchorFollowItem } from "../follow/types";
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

type FollowMenuData = {
  current: AnchorFollowItem | null;
  groups: FollowGroup[];
  unavailable: boolean;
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

export function createLiveRoomCardActions(options: {
  lookupRoom?: LiveApi["lookupRoom"];
  follows?: AnchorFollowApi;
}) {
  const menuVisible = signal(false);
  const currentNotice = signal<CardNotice | null>(null);

  let disposed = false;
  let sequence = 0;

  cleanup(() => {
    disposed = true;
    sequence += 1;
    menuVisible.set(false);
  });

  function isCurrent(token: number): boolean {
    return !disposed && token === sequence;
  }

  function setNotice(token: number, notice: CardNotice | null): void {
    if (isCurrent(token)) currentNotice.set(notice);
  }

  function beginAction(token: number): boolean {
    if (!isCurrent(token)) return false;
    currentNotice.set(null);
    return true;
  }

  async function readFollowMenuData(
    follows: AnchorFollowApi,
    target: LiveRoomTarget,
    token: number,
  ): Promise<FollowMenuData> {
    let items: AnchorFollowItem[];
    try {
      items = await follows.list();
    } catch {
      setNotice(token, {
        text: "无法读取已有关注，关注操作暂不可用。",
        failed: true,
      });
      return { current: null, groups: [], unavailable: true };
    }
    if (!isCurrent(token)) return { current: null, groups: [], unavailable: true };

    const current =
      items.find((item) => item.siteId === target.siteId && item.roomId === target.roomId) ?? null;
    if (current) return { current, groups: [], unavailable: false };

    try {
      return {
        current: null,
        groups: sortFollowGroups(await follows.listTags()),
        unavailable: false,
      };
    } catch {
      setNotice(token, {
        text: "无法读取关注分组，仅可关注到未分组。",
        failed: true,
      });
      return { current: null, groups: [], unavailable: false };
    }
  }

  async function showMenu(
    token: number,
    target: LiveRoomTarget,
    room: LiveRoomItem,
    point: Point,
  ): Promise<void> {
    const follows = options.follows;
    const followData = follows ? await readFollowMenuData(follows, target, token) : null;
    if (!isCurrent(token)) return;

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

    async function copyText(value: string, label: string): Promise<void> {
      try {
        const result = await Clipboard.writeText(value);
        if (isCurrent(token)) currentNotice.set(clipboardNotice(result, label));
      } catch {
        setNotice(token, {
          text: `复制${label}失败，请手动复制。`,
          failed: true,
        });
      }
    }

    async function copyRoomLink(): Promise<void> {
      if (!beginAction(token)) return;
      const url = roomLink(await resolveRoom());
      if (!isCurrent(token)) return;
      if (!url) {
        setNotice(token, {
          text: "获取房间链接失败，请稍后重试。",
          failed: true,
        });
        return;
      }
      await copyText(url, "房间链接");
    }

    async function copyRoomNumber(): Promise<void> {
      if (!beginAction(token)) return;
      await copyText(roomNumber, "房间号");
    }

    async function addFollow(groupId: string | null): Promise<void> {
      if (!beginAction(token)) return;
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
        setNotice(token, { text: "已关注主播", failed: false });
      } catch {
        setNotice(token, {
          text: "关注操作失败，请检查网络后重试。",
          failed: true,
        });
      }
    }

    async function removeFollow(item: AnchorFollowItem): Promise<void> {
      if (!beginAction(token) || !follows) return;
      try {
        await follows.remove(item.siteId, item.roomId);
        setNotice(token, {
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
      if (!beginAction(token)) return;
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

    const menuItems: DesktopMenuItem[] = [
      {
        label: "复制房间链接",
        icon: link2Icon,
        disabled: !canResolveLink,
        onSelect: () => void copyRoomLink(),
      },
      {
        label: "复制房间号",
        icon: hashIcon,
        disabled: roomNumber.length === 0,
        onSelect: () => void copyRoomNumber(),
      },
    ];

    if (follows && followData) {
      if (followData.current) {
        const item = followData.current;
        menuItems.push(
          { type: "separator" },
          {
            label: "取消关注",
            icon: banIcon,
            destructive: true,
            onSelect: () => void removeFollow(item),
          },
        );
      } else if (!followData.unavailable) {
        const groupItems: DesktopMenuItem[] = followData.groups.map((group) => ({
          label: group.name,
          icon: folderOpenIcon,
          onSelect: () => void addFollow(group.id),
        }));
        groupItems.push({
          label: "未分组",
          icon: listFilterIcon,
          onSelect: () => void addFollow(null),
        });
        menuItems.push(
          { type: "separator" },
          {
            label: "关注主播",
            icon: followIcon,
            submenu: groupItems,
          },
        );
      }
    }

    menuItems.push(
      { type: "separator" },
      {
        label: "在浏览器中打开",
        icon: externalLinkIcon,
        disabled: !canResolveLink,
        onSelect: () => void openInBrowser(),
      },
    );

    try {
      await DesktopMenu.popup(menuItems, point);
    } catch {
      setNotice(token, {
        text: "无法打开房间操作菜单，请重试。",
        failed: true,
      });
    } finally {
      if (isCurrent(token)) menuVisible.set(false);
    }
  }

  function open(target: LiveRoomTarget, room: LiveRoomItem, point: Point): void {
    if (disposed) return;
    const token = ++sequence;
    menuVisible.set(true);
    currentNotice.set(null);
    void showMenu(
      token,
      { siteId: target.siteId, roomId: target.roomId },
      { ...room },
      { x: point.x, y: point.y },
    ).catch(() => {
      if (!isCurrent(token)) return;
      menuVisible.set(false);
      setNotice(token, {
        text: "无法打开房间操作菜单，请重试。",
        failed: true,
      });
    });
  }

  function reset(): void {
    sequence += 1;
    menuVisible.set(false);
    currentNotice.set(null);
  }

  return {
    open,
    menuOpen: () => menuVisible(),
    reset,
    notice: () => currentNotice(),
  };
}
