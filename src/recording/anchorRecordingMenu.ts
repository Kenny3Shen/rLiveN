import type { MenuItem } from "nsh/desktop";
import type { AnchorFollowItem } from "../follow/types";
import { type RecordingController, recordingMessage } from "./recordingController";

export function anchorRecordingMenu(
  controller: RecordingController | undefined,
  item: AnchorFollowItem,
  busy: boolean,
  reload: () => void,
): MenuItem[] {
  const target = controller?.targetForFollow(item);
  if (!controller || !target) return [];
  const active = controller.activeFor(target);
  return [
    {
      label: active ? "停止录制并保存" : "开始录制",
      disabled: busy || controller.busy(target) || (!active && item.liveStatus !== true),
      onSelect: () => active ? void controller.stop(active) : void controller.startFollow(item),
    },
    {
      label: "自动录制",
      checked: item.autoRecord === true,
      disabled: busy,
      onSelect: () => {
        void controller.toggleAuto(item).then(reload).catch((error) => {
          controller.notify(`无法更新自动录制：${recordingMessage(error)}`, true);
        });
      },
    },
  ];
}
