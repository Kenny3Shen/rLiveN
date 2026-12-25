import { split } from "nsh";
import { ConfirmDialog, type ConfirmDialogProps } from "../ui";

const descriptions = {
  anchor: "这位主播将从关注列表中移除。",
  channel: "这个频道将从 IPTV 关注列表中移除。",
  author: "这位 UP 主将从视频关注列表中移除。",
};

type UnfollowDialogProps = Omit<ConfirmDialogProps, "title" | "description" | "icon" | "confirmLabel"> & {
  kind: keyof typeof descriptions;
  name: string;
};

export function UnfollowDialog(props: UnfollowDialogProps) {
  const [target, dialog] = split(props, ["kind", "name"]);
  return (
    <ConfirmDialog
      {...dialog}
      icon="follow"
      title={`取消关注「${target.name}」？`}
      description={descriptions[target.kind]}
      confirmLabel="取消关注"
    />
  );
}
