import { SENTENCE_GAP_TOLERANCE } from '@/shared/constants';
import type { CaptionData, RawCue, Sentence } from '@/shared/types';

export interface SentenceOptions {
  pauseGapSec?: number;
  maxSentenceChars?: number;
  maxSentenceDurationSec?: number;
}

const SENTENCE_END_RE = /[.!?。！？…]["'”’)\]]*\s*$/;
const CJK_CHAR_RE = /[\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const NO_SPACE_BEFORE_RE = /^[,.;:!?，。；：！？、)\]}]/;

function joinText(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  const last = a[a.length - 1]!;
  const first = b[0]!;
  if (CJK_CHAR_RE.test(last) || CJK_CHAR_RE.test(first) || NO_SPACE_BEFORE_RE.test(first)) {
    return `${a}${b}`;
  }
  return `${a} ${b}`;
}

function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Trim, filter and sort raw cues into a well-formed timeline. */
export function normalizeCues(rawCues: RawCue[]): RawCue[] {
  const out: RawCue[] = [];
  for (const cue of rawCues) {
    const text = normalizeText(cue.text ?? '');
    if (!text) continue;
    const start = Number.isFinite(cue.start) ? Math.max(0, cue.start) : 0;
    let end = Number.isFinite(cue.end) ? cue.end : start + 1;
    if (end <= start) end = start + 0.4;
    out.push({ start: Math.round(start * 1000) / 1000, end: Math.round(end * 1000) / 1000, text });
  }
  out.sort((a, b) => a.start - b.start || a.end - b.end);
  return out;
}

function tokenSet(text: string): Set<string> {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  return new Set(tokens);
}

function containmentRatio(part: Set<string>, whole: Set<string>): number {
  if (part.size === 0) return 0;
  let hit = 0;
  for (const token of part) if (whole.has(token)) hit += 1;
  return hit / part.size;
}

/**
 * Collapse rolling/accumulating ASR captions.
 * Example: "all" → "all right" → "all right so" becomes one cue.
 */
export function dedupeRolling(cues: RawCue[]): RawCue[] {
  const out: RawCue[] = [];
  for (const cue of cues) {
    const prev = out[out.length - 1];
    if (!prev) {
      out.push({ ...cue });
      continue;
    }
    const gap = cue.start - prev.end;

    if (
      cue.text.length > prev.text.length &&
      cue.text.startsWith(prev.text) &&
      gap <= 0.6
    ) {
      out[out.length - 1] = {
        ...prev,
        text: cue.text,
        end: Math.max(prev.end, cue.end),
      };
      continue;
    }

    if (prev.text.startsWith(cue.text) && gap <= 0.6) {
      out[out.length - 1] = { ...prev, end: Math.max(prev.end, cue.end) };
      continue;
    }

    if (gap <= 0.3) {
      const prevTokens = tokenSet(prev.text);
      const cueTokens = tokenSet(cue.text);
      const prevInCue = containmentRatio(prevTokens, cueTokens);
      const cueInPrev = containmentRatio(cueTokens, prevTokens);
      if (Math.max(prevInCue, cueInPrev) >= 0.85) {
        const longer = cue.text.length >= prev.text.length ? cue.text : prev.text;
        out[out.length - 1] = {
          start: prev.start,
          end: Math.max(prev.end, cue.end),
          text: longer,
        };
        continue;
      }
    }

    out.push({ ...cue });
  }
  return out;
}

/** Merge fragment cues into readable sentences for translation and display. */
export function mergeIntoSentences(cues: RawCue[], options: SentenceOptions = {}): Sentence[] {
  const gapSec = options.pauseGapSec ?? 0.9;
  const maxChars = options.maxSentenceChars ?? 140;
  const maxDur = options.maxSentenceDurationSec ?? 16;

  const sentences: Sentence[] = [];
  let start = 0;
  let end = 0;
  let text = '';
  let active = false;

  const flush = (): void => {
    if (!active) return;
    const cleaned = text.trim();
    if (cleaned) {
      sentences.push({ id: sentences.length, start, end, text: cleaned });
    }
    active = false;
    text = '';
  };

  for (const cue of cues) {
    if (active && cue.start - end > gapSec) flush();
    if (!active) {
      start = cue.start;
      end = cue.end;
      text = cue.text;
      active = true;
    } else {
      end = Math.max(end, cue.end);
      text = joinText(text, cue.text);
    }
    if (
      SENTENCE_END_RE.test(text) ||
      text.length >= maxChars ||
      end - start >= maxDur
    ) {
      flush();
    }
  }
  flush();
  return sentences;
}

/** Full caption preprocessing pipeline used by the content pipeline. */
export function buildCaptionData(rawCues: RawCue[], options?: SentenceOptions): CaptionData {
  const normalized = normalizeCues(rawCues);
  const cues = dedupeRolling(normalized);
  const sentences = mergeIntoSentences(cues, options);
  return { cues, sentences };
}

/**
 * Find the sentence active at a given playback time.
 * Small gaps keep the previous sentence visible to avoid flicker.
 */
export function findActiveSentenceIndex(sentences: Sentence[], timeSec: number): number {
  if (sentences.length === 0) return -1;
  const t = Math.max(0, timeSec);
  let lo = 0;
  let hi = sentences.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const sentence = sentences[mid]!;
    if (sentence.start <= t + 0.15) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (ans < 0) return -1;
  const sentence = sentences[ans]!;
  return t <= sentence.end + SENTENCE_GAP_TOLERANCE ? ans : -1;
}
