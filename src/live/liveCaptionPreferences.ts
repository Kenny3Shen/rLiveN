import { Settings, type LiveCaptionPreferences } from "rlive-native";

let pending: Promise<unknown> = Promise.resolve();

export function updateLiveCaptionPreferences(patch: Partial<LiveCaptionPreferences>) {
  const update = pending.then(async () => {
    const current = await Settings.getLiveCaptionPreferences();
    return Settings.setLiveCaptionPreferences({ ...current, ...patch });
  });
  pending = update.catch(() => undefined);
  return update;
}
