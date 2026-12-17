import { cleanup, computed, linkedSignal } from "nsh";
import { LiveCaptions } from "rlive-native";
import type { LiveCaptionSession } from "./liveCaptionSession";

let consentGranted = false;

type Request = { key: string | number; phase: "checking" | "confirming" };

export function createLiveCaptionConsent(options: {
  session: LiveCaptionSession;
  eligibleKey: () => string | number | null;
  reveal: () => void;
}) {
  const { session, eligibleKey, reveal } = options;
  const keyForRequest = computed(() => eligibleKey());
  const request = linkedSignal<Request | null>(() => { keyForRequest(); return null; });
  const busy = () => request() !== null;
  const open = () => request()?.phase === "confirming";
  const disabled = () => busy() || (!session.enabled() && eligibleKey() === null);
  const dismiss = () => request.set(null);
  let disposed = false;

  cleanup(() => {
    disposed = true;
    dismiss();
  });

  async function toggle() {
    if (disposed || busy()) return;
    if (session.enabled()) {
      session.disable();
      reveal();
      return;
    }
    const key = eligibleKey();
    if (key === null) return;
    const current: Request = { key, phase: "checking" };
    request.set(current);
    const ready = consentGranted || await LiveCaptions.resourcesReady().catch(() => false);
    if (disposed || request() !== current) return;
    if (eligibleKey() !== key) return dismiss();
    if (ready) {
      dismiss();
      session.enable();
    } else {
      request.set({ key, phase: "confirming" });
    }
    reveal();
  }

  function confirm() {
    const current = request();
    if (current === null) return;
    dismiss();
    if (disposed || current.phase !== "confirming" || current.key !== eligibleKey()) return;
    consentGranted = true;
    session.enable();
    reveal();
  }

  function cancel() {
    if (request() === null) return;
    dismiss();
    if (!disposed) reveal();
  }

  function reset() {
    dismiss();
    session.disable();
  }

  return { busy, open, disabled, toggle, confirm, cancel, reset };
}
