import { AppDiagnostics } from "rlive-native";

type FailureKind =
  | "live-browse"
  | "live-room"
  | "live-source"
  | "live-render"
  | "iptv-playlist"
  | "iptv-source"
  | "iptv-render";

export function reportFailure(kind: FailureKind): void {
  void AppDiagnostics.report(kind).catch(() => {});
}

export async function diagnose<T>(kind: FailureKind, operation: Promise<T>): Promise<T> {
  try {
    return await operation;
  } catch (error) {
    reportFailure(kind);
    throw error;
  }
}
