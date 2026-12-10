export function formatRecordingTime(milliseconds: number): string {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  const minutes = Math.floor(seconds / 60);
  const clock = `${String(minutes % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
  return minutes >= 60 ? `${Math.floor(minutes / 60)}:${clock}` : clock;
}
const statusLabels: Record<string, string> = {
  recording: "录制中", completed: "已保存", interrupted: "已中断", failed: "失败",
};

export function recordingStatusLabel(status: string): string {
  return statusLabels[status] ?? "未知状态";
}

export function formatRecordingDate(milliseconds: number): string {
  const date = new Date(milliseconds);
  const clock = [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${clock}`;
}
