export type StorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

/** 非浏览器环境或隐私限制下，记忆功能静默降级，不影响主流程。 */
export function browserStorage(): StorageLike | null {
  try {
    return (globalThis as { window?: { localStorage?: StorageLike } }).window?.localStorage ?? null;
  } catch {
    return null;
  }
}
