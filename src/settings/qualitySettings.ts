import type { QualityLevel } from "../shared/types/player";

export type QualitySettingsApi = {
  load(): Promise<string>;
  save(level: QualityLevel): Promise<string>;
};

const QUALITY_LABELS: Record<QualityLevel, string> = {
  high: "最高",
  mid: "中间",
  low: "最低",
};

export function normalizeQualityLevel(value: unknown): QualityLevel {
  return value === "mid" || value === "low" ? value : "high";
}

export function qualityLevelLabel(level: QualityLevel): string {
  return QUALITY_LABELS[level];
}
