import { Settings, type StartupPreferences } from "rlive-native";

export type StartupRead = Promise<StartupPreferences | null>;

export function readStartupPreferences(): StartupRead {
  return Settings.getStartupPreferences().catch(() => null);
}

export function initialReader<Key extends keyof StartupPreferences>(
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
