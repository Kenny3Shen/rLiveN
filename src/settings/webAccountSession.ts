import { cleanup, computed, resource, signal } from "nsh";
import { Accounts, type WebAccountProfile } from "rlive-native";
import { SITE_LABELS } from "../shared/siteId";

export const accountSites = ["bilibili", "douyu", "huya", "douyin"] as const;
export type AccountSite = (typeof accountSites)[number];
export type WebAccountSession = ReturnType<typeof createWebAccountSession>;

const RECHECK_INTERVAL_MS = 60 * 60 * 1_000;

export function createWebAccountSession() {
  const started = signal(false);
  const profiles = new Map(accountSites.map((site) => [
    site,
    resource(started, (): Promise<WebAccountProfile | undefined> => Accounts.getProfile(site)),
  ] as const));
  const profile = (site: AccountSite) => profiles.get(site)!;
  const expiredCookieDescription = computed(() => {
    const expired = accountSites.filter((site) => {
      const current = profile(site)();
      return current?.hasCookie && current.status === "expired";
    });
    return expired.length ? "Cookie 已失效：" + expired.map((site) => SITE_LABELS[site]).join("、") : undefined;
  });

  function check() {
    if (!started()) {
      started.set(true);
      return;
    }
    for (const current of profiles.values()) {
      if (!current.loading()) current.refetch();
    }
  }

  function credentialsChanged(sites: readonly string[] = accountSites) {
    for (const [site, current] of profiles) {
      if (!sites.includes(site)) continue;
      current.mutate(undefined);
      current.refetch();
    }
  }

  const timer = setInterval(() => {
    for (const current of profiles.values()) {
      if (!current.loading() && current()?.hasCookie && current()?.status !== "expired") current.refetch();
    }
  }, RECHECK_INTERVAL_MS);
  cleanup(() => clearInterval(timer));

  return { profile, expiredCookieDescription, check, credentialsChanged };
}
