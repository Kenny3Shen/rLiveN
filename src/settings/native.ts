import { Settings } from "rlive-native";
import type { ProxySettingsApi } from "./proxySettings";
import type { QualitySettingsApi } from "./qualitySettings";

export const proxySettingsApi: ProxySettingsApi = {
  load: () => Settings.getProxySettings(),
  save: (mode, address) => Settings.setProxySettings(mode, address),
};

export const platformSettingsApi = {
  load: () => Settings.getDisabledSiteIds(),
  setSiteEnabled: (siteId: string, enabled: boolean) => Settings.setSiteEnabled(siteId, enabled),
};

export const qualitySettingsApi: QualitySettingsApi = {
  load: () => Settings.getQualityLevel(),
  save: (level) => Settings.setQualityLevel(level),
};

export const roomCardPreviewSettingsApi = {
  load: () => Settings.getRoomCardPreviewEnabled(),
  save: (enabled: boolean) => Settings.setRoomCardPreviewEnabled(enabled),
};
