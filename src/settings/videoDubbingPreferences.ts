import { signal } from "nsh";
import { Settings, type VideoDubbingPreferences } from "rlive-native";

const saved = signal<VideoDubbingPreferences | null>(null);
let pending: Promise<VideoDubbingPreferences> | undefined;

export const dubbingPreferences = () => saved();

export function loadDubbingPreferences() {
  if (!pending) {
    const request = Settings.getVideoDubbingPreferences().then((preferences) => {
      if (pending === request) saved.set(preferences);
      return saved() ?? preferences;
    }).finally(() => {
      if (pending === request) pending = undefined;
    });
    pending = request;
  }
  return pending;
}

export async function saveDubbingPreferences(next: VideoDubbingPreferences) {
  const preferences = await Settings.setVideoDubbingPreferences(next);
  pending = undefined;
  saved.set(preferences);
  return preferences;
}
