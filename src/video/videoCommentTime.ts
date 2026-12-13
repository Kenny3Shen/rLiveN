export type VideoTimeMatch = { label: string; seconds: number; start: number; end: number };

export function findVideoTimes(content: string): VideoTimeMatch[] {
  const matches: VideoTimeMatch[] = [];
  const pattern = /(?:^|[\s(（\[])(\d{1,2}[:：]\d{1,2}(?:[:：]\d{1,2})?)(?![:：\d])/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) !== null) {
    const label = match[1];
    const parts = label.split(/[:：]/).map(Number);
    if (parts.some((part) => !Number.isInteger(part) || part < 0) || parts[parts.length - 1] >= 60 || (parts.length === 3 && parts[1] >= 60)) continue;
    matches.push({
      label,
      seconds: parts.reduce((total, part) => total * 60 + part, 0),
      start: match.index + match[0].length - label.length,
      end: match.index + match[0].length,
    });
  }
  return matches;
}

export function parseVideoTime(content: string): { label: string; seconds: number } | null {
  return findVideoTimes(content)[0] ?? null;
}

export function parseDescriptionTime(value: string): { label: string; seconds: number } | null {
  const matched = /(\d{1,2}[:：]\d{1,2}(?:[:：]\d{1,2})?)\s*(?:-|—|~|～)?\s*$/.exec(value.trim());
  if (!matched) return parseVideoTime(value);
  return parseVideoTime(matched[1]);
}
