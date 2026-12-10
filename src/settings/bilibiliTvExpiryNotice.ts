import { cleanup } from "nsh";
import { BilibiliTv } from "rlive-native";

const STARTUP_CHECK_DELAY_MS = 1_200;

export type BilibiliTvExpiryNoticeControls = {
  authorizationChanged: () => void;
};

export function createBilibiliTvExpiryNotice(options: {
  show: () => void;
  dismiss: () => void;
}): BilibiliTvExpiryNoticeControls {
  let disposed = false;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  cleanup(() => {
    disposed = true;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  });

  async function check() {
    const checkedRevision = revision;
    try {
      const profile = await BilibiliTv.getProfile();
      if (disposed || checkedRevision !== revision) return;
      if (profile.hasToken && profile.status === "expired") options.show();
    } catch {
      return;
    }
  }

  timer = setTimeout(() => {
    timer = undefined;
    void check();
  }, STARTUP_CHECK_DELAY_MS);

  return {
    authorizationChanged() {
      if (disposed) return;
      revision += 1;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      options.dismiss();
    },
  };
}
