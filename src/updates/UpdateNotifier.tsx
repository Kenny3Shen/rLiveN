import { effect } from "nsh";
import { useFeedback } from "../ui";
import { updateNotice } from "./updateSession";

export function UpdateNotifier() {
  const notify = useFeedback("update-available");
  effect(() => {
    const notice = updateNotice();
    if (!notice) return;
    notify({
      kind: "info",
      text: `发现${notice.kind === "package" ? "界面" : ""}新版本 ${notice.update.version}，可在「设置 → 关于 rLiveN」中更新。`,
    });
  });
  return null;
}
