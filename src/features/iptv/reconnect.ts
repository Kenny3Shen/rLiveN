const reconnectDelaysMs = [1_000, 2_500] as const;

export type IptvReconnectAction =
  | { type: "retry"; attempt: number; delayMs: number }
  | { type: "fail" };

export function nextIptvReconnectAction(completedAttempts: number): IptvReconnectAction {
  const attempt = Math.max(0, Math.floor(completedAttempts)) + 1;
  const delayMs = reconnectDelaysMs[attempt - 1];
  return delayMs === undefined ? { type: "fail" } : { type: "retry", attempt, delayMs };
}

export function createIptvReconnect() {
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  return {
    schedule(reconnect: () => void): IptvReconnectAction | { type: "pending" } {
      if (timer !== undefined) return { type: "pending" };
      const action = nextIptvReconnectAction(attempt);
      if (action.type === "retry") {
        attempt = action.attempt;
        timer = setTimeout(() => {
          timer = undefined;
          reconnect();
        }, action.delayMs);
      }
      return action;
    },
    reset() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      attempt = 0;
    },
  };
}
