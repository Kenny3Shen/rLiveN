export type ProxyMode = "auto" | "off" | "custom";

export type ProxySettings = {
  mode: ProxyMode;
  address: string | null;
};

export type ProxySettingsInput = {
  mode: string;
  address?: string | null;
};

export type ProxySettingsApi = {
  load(): Promise<ProxySettingsInput>;
  save(mode: string, address?: string | null): Promise<void>;
};

export function normalizeProxyMode(value: string): ProxyMode {
  return value === "off" || value === "custom" ? value : "auto";
}

export function proxyModeDescription(mode: ProxyMode, hasAddress: boolean): string {
  switch (mode) {
    case "off":
      return "忽略系统代理与环境变量，始终直连";
    case "custom":
      return hasAddress ? "使用填写或已保存的代理地址" : "填写代理地址后生效";
    case "auto":
      return "跟随系统代理与环境变量。斗鱼签到通过代理建立连接失败时会尝试直连";
  }
}
