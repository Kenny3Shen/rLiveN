export type VideoTimeMatch = { label: string; seconds: number; start: number; end: number };

function timestampSeconds(label: string): number | null {
  const parts = label.split(/[:：]/);
  if (parts.length !== 2 && parts.length !== 3) return null;
  if (!parts.slice(1).every((part) => /^[0-5]\d$/.test(part))) return null;
  const seconds = parts.reduce((total, part) => total * 60 + Number(part), 0);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

function invalidBoundary(char: string | undefined): boolean {
  return char !== undefined && /[\w.:：/]/.test(char);
}

export function findVideoTimes(content: string): VideoTimeMatch[] {
  const matches: VideoTimeMatch[] = [];
  for (const match of content.matchAll(/\d+(?:[:：]\d+)+/g)) {
    const label = match[0];
    const start = match.index;
    const end = start + label.length;
    if (invalidBoundary(content[start - 1]) || invalidBoundary(content[end])) continue;
    const seconds = timestampSeconds(label);
    if (seconds === null) continue;
    matches.push({ label, seconds, start, end });
  }
  return matches;
}

export function parseVideoTime(content: string): { label: string; seconds: number } | null {
  return findVideoTimes(content)[0] ?? null;
}

export function parseDescriptionTime(value: string): { label: string; seconds: number } | null {
  const trimmed = value.trim().replace(/\s*(?:-|—|~|～)\s*$/, "");
  const matches = findVideoTimes(trimmed);
  const last = matches[matches.length - 1];
  if (last && last.end === trimmed.length) return { label: last.label, seconds: last.seconds };
  return matches[0] ?? null;
}
