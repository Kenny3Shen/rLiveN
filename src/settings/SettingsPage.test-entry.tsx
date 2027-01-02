import { host, mount, signal } from "nsh";
import type { NotificationPermission } from "nsh";
import { SettingsPage, type LiveStartNotificationControls } from "./SettingsPage";
import type { ProxySettingsInput } from "./proxySettings";
import { initializeUpdateCheck } from "../updates/updateSession";
import { createWebAccountSession } from "./webAccountSession";
import { initializeWindowAppearance } from "./windowBackdrop";

let proxy: ProxySettingsInput = {
  mode: "auto",
  address: null,
};

const notificationEnabled = signal(true);
const notificationState = signal<"loading" | "ready" | "error">("ready");
const notificationPermission = signal<NotificationPermission | "loading" | "error">("default");
const notificationPending = signal(false);
const notificationError = signal<string | null>(null);

const liveStartNotifications: LiveStartNotificationControls = {
  enabled: () => notificationEnabled(),
  state: () => notificationState(),
  permission: () => notificationPermission(),
  pending: () => notificationPending(),
  error: () => notificationError(),
  setEnabled: (enabled) => notificationEnabled.set(enabled),
  requestPermission: () => notificationPermission.set("granted"),
  reload: () => {
    notificationError.set(null);
    notificationState.set("ready");
  },
  refreshPermission: () => notificationPermission.set("granted"),
};

function TestEntry() {
  initializeWindowAppearance();
  const params = host.params as { recordingEnabled?: boolean; autoUpdateCheck?: boolean };
  if (params.autoUpdateCheck) initializeUpdateCheck();
  const webAccounts = createWebAccountSession();
  return (
    <SettingsPage
      webAccounts={webAccounts}
      recordingEnabled={params.recordingEnabled === true}
      liveStartNotifications={liveStartNotifications}
      loadProxySettings={async () => ({ ...proxy })}
      saveProxySettings={async (mode, address) => {
        proxy = { mode, address: address ?? null };
      }}
    />
  );
}

mount(() => <TestEntry />);
