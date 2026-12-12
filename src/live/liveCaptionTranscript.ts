import { batch, signal } from "nsh";

export type CaptionTranscriptEntry = {
  id: number;
  kind: "source" | "caption";
  text: string;
  at: number;
  speakerId: number | null;
  translation?: string | null;
};

const entries = signal<CaptionTranscriptEntry[]>([]);
const sourceTitle = signal("语音字幕");
const partial = signal<string | null>(null);
const notice = signal<string | null>(null);
const active = signal(false);
const fontSize = signal(20);
let nextId = 0;
let sourceKey: string | null = null;
let owner: object | null = null;

export const captionTranscript = { entries, sourceTitle, partial, notice, active, fontSize };

export function publishCaptionTranscript(update: {
  owner: object;
  sourceKey: string;
  sourceTitle: string;
  active: boolean;
  partial: string | null;
  notice: string | null;
  fontSize: number;
  segments: { text: string; speakerId?: number | null }[];
}) {
  owner = update.owner;
  const captions: CaptionTranscriptEntry[] = [];
  batch(() => {
    const incoming: CaptionTranscriptEntry[] = [];
    if (sourceKey !== update.sourceKey) {
      sourceKey = update.sourceKey;
      incoming.push({ id: ++nextId, kind: "source", text: update.sourceTitle, at: Date.now(), speakerId: null });
    }
    sourceTitle.set(update.sourceTitle);
    active.set(update.active);
    partial.set(update.partial);
    notice.set(update.notice);
    fontSize.set(update.fontSize);
    for (const segment of update.segments) {
      const entry: CaptionTranscriptEntry = { id: ++nextId, kind: "caption", text: segment.text, at: Date.now(), speakerId: segment.speakerId ?? null };
      incoming.push(entry);
      captions.push(entry);
    }
    if (incoming.length) entries.update((current) => [...current, ...incoming]);
  });
  return captions;
}

export function patchCaptionTranslation(id: number, translation: string) {
  entries.update((current) => current.map((entry) => entry.id === id ? { ...entry, translation } : entry));
}

export function releaseCaptionTranscript(previousOwner: object) {
  if (owner !== previousOwner) return;
  owner = null;
  batch(() => {
    active.set(false);
    partial.set(null);
    notice.set(null);
  });
}

export function clearCaptionTranscript() {
  sourceKey = null;
  entries.set([]);
}
