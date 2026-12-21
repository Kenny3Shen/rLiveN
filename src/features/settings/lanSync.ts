const LAN_SYNC_TTL_SECONDS = 5 * 60;

export type LanSyncSessionState = "waiting" | "completed" | "expired" | "locked" | "stopped";

export type LanSyncSessionInfo = {
  addresses: string[];
  code: string;
  expires_at: number;
  status: LanSyncSessionState;
};

export type ProfileImportResult = {
  follows: number;
  video_follows?: number;
  video_follow_groups?: number;
  iptv_favorites?: number;
  iptv_favorite_groups?: number;
  tags: number;
  history: number;
  settings: boolean;
};

export function isSecureLanSyncCode(code: string): boolean {
  return /^[A-Za-z0-9_-]{22}$/.test(code.trim());
}

export function validateLanSyncReceiver(address: string, code: string): string | null {
  if (!address.trim()) return "请输入发送设备显示的同步地址";
  if (!/^\d{6}$/.test(code.trim()) && !isSecureLanSyncCode(code)) {
    return "请输入 6 位数字配对码或 22 位加密配对码";
  }
  return null;
}

export function lanSyncCountdown(expiresAt: number, now: number): string {
  const remainingSeconds = Math.min(
    LAN_SYNC_TTL_SECONDS,
    Math.max(0, Math.ceil((expiresAt - now) / 1_000)),
  );
  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export function profileImportSummary(result: ProfileImportResult): string {
  return `已合并 ${result.follows} 个主播关注、${result.video_follows ?? 0} 个视频关注、${result.video_follow_groups ?? 0} 个视频关注分组、${result.iptv_favorites ?? 0} 个 IPTV 关注、${result.iptv_favorite_groups ?? 0} 个 IPTV 分组、${result.tags} 个标签和 ${result.history} 条历史记录。`;
}
