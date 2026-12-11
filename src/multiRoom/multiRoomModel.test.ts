import { expect, test } from "nsh/test";
import {
  compactMultiRoomSlots,
  createMultiRoomEntry,
  emptyMultiRoomSlots,
  formatMediaClock,
  multiRoomGridStyle,
  multiRoomKey,
  multiRoomRoomCount,
  multiRoomSlotStyle,
  parseMultiRoomPersistedState,
  swapMultiRoomSlots,
  visibleMultiRoomSlots,
  type MultiRoomEntry,
  type MultiRoomSlot,
} from "./multiRoomModel";

function room(roomId: string): MultiRoomEntry {
  return createMultiRoomEntry(
    {
      siteId: "bilibili",
      roomId,
      title: `直播间 ${roomId}`,
      userName: `主播 ${roomId}`,
    },
    roomId === "a",
  );
}

function occupied(...roomIds: string[]): MultiRoomSlot[] {
  const slots = emptyMultiRoomSlots();
  roomIds.forEach((roomId, index) => {
    slots[index] = room(roomId);
  });
  return slots;
}

test("压缩空槽，并在主画面移到空槽时保留主画面", () => {
  const slots = emptyMultiRoomSlots();
  slots[0] = room("a");
  slots[2] = room("b");
  slots[4] = room("c");

  const compacted = compactMultiRoomSlots(slots);
  expect(multiRoomRoomCount(compacted)).toBe(3);
  expect(compacted.slice(0, 4).map((entry) => entry?.roomId ?? null)).toEqual([
    "a",
    "b",
    "c",
    null,
  ]);

  const movedMain = swapMultiRoomSlots(compacted, 0, 3);
  expect(movedMain.slice(0, 4).map((entry) => entry?.roomId ?? null)).toEqual([
    "b",
    null,
    "c",
    "a",
  ]);
  expect(movedMain[0]).toMatchObject({ volume: 80, muted: false });
  expect(movedMain[3]).toMatchObject({ muted: true });

  const swapped = swapMultiRoomSlots(compacted, 0, 1);
  expect(swapped.slice(0, 3).map((entry) => entry?.roomId ?? null)).toEqual([
    "b",
    "a",
    "c",
  ]);
  expect(swapped[0]).toMatchObject({ volume: 80, muted: false });
  expect(swapped[1]).toMatchObject({ muted: true });
});

test("持久化恢复会去重、容错，并在房间数超出布局时回到六画面", () => {
  const restored = parseMultiRoomPersistedState(
    JSON.stringify({
      slots: [
        {
          siteId: "bilibili",
          roomId: " 1 ",
          title: "",
          user_name: "主播一",
          volume: 130,
          muted: false,
        },
        { site_id: "huya", room_id: "2", volume: -5, muted: true },
        { siteId: "bilibili", roomId: "1" },
        { siteId: "unknown", roomId: "3" },
        { siteId: "douyu", roomId: "4", cover: " https://example.test/4.jpg " },
      ],
      layout: 2,
      fourLayout: "equal",
      energySaving: true,
    }),
  );

  expect(restored?.layout).toBe(6);
  expect(restored?.fourLayout).toBe("equal");
  expect(restored?.energySaving).toBe(true);
  expect(multiRoomRoomCount(restored?.slots ?? [])).toBe(3);
  expect(restored?.slots[0]).toMatchObject({
    key: multiRoomKey("bilibili", "1"),
    roomId: "1",
    title: "主播一",
    volume: 100,
  });
  expect(restored?.slots[1]).toMatchObject({
    roomId: "2",
    volume: 0,
    muted: true,
  });
  expect(restored?.slots[2]).toMatchObject({
    roomId: "4",
    cover: "https://example.test/4.jpg",
    volume: 80,
  });
  expect(parseMultiRoomPersistedState("{")).toBeNull();
});

test("二、四、六画面与铺满窗口使用对应网格，起播时钟格式化稳定", () => {
  const slots = occupied("a", "b");
  expect(visibleMultiRoomSlots(slots, 4, false)).toHaveLength(4);
  expect(visibleMultiRoomSlots(slots, 4, true)).toEqual([
    { kind: "room", slotIndex: 0, room: slots[0] },
  ]);

  expect(multiRoomGridStyle(2, "main-left", false).gridTemplateColumns).toBe(
    "repeat(2, minmax(0, 1fr))",
  );
  expect(multiRoomSlotStyle(0, 4, "main-left", false).gridColumn).toBe(
    "1 / span 2",
  );
  expect(multiRoomSlotStyle(0, 6, "main-left", false).gridRow).toBe(
    "2 / span 2",
  );
  expect(multiRoomGridStyle(6, "main-left", true).gridTemplateColumns).toBe(
    "1fr",
  );

  expect(formatMediaClock(0)).toBe("00:00");
  expect(formatMediaClock(65.9)).toBe("01:05");
  expect(formatMediaClock(3661)).toBe("1:01:01");
  expect(formatMediaClock(Number.NaN)).toBe("00:00");
});
