import { Settings, type LiveRoomPage, type StartupPreferences } from "rlive-native";

export type StartupRecommendations = Promise<LiveRoomPage | null>;

type StartupSnapshot = Omit<StartupPreferences, "recommendations"> & {
  recommendations: StartupRecommendations;
};

export type StartupRead = Promise<StartupSnapshot | null>;

export function readCachedRecommendations(siteId: string): StartupRecommendations {
  return Settings.getStartupRecommendations(siteId).catch(() => null);
}

export async function readStartupPreferences(): StartupRead {
  const settings = await Settings.getStartupPreferences(true).catch(() => null);
  if (!settings) return null;
  const recommendations = readCachedRecommendations(settings.liveSites.defaultSite);
  return { ...settings, recommendations };
}

export function initialReader<Key extends Exclude<keyof StartupPreferences, "recommendations">>(
  startup: StartupRead | undefined,
  key: Key,
  reload: () => Promise<StartupPreferences[Key]>,
) {
  return async () => {
    const first = startup;
    startup = undefined;
    return (first && (await first)?.[key]) ?? reload();
  };
}
