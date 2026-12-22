import { CONTEXT_LIMITS } from '@/shared/constants';
import type { ContextPair, Sentence } from '@/shared/types';

export interface BatchPlan {
  id: number;
  sentenceIds: number[];
  charCount: number;
}

export interface PlanOptions {
  maxSentences: number;
  maxChars: number;
}

/** Group consecutive sentences into translation batches with size limits. */
export function planBatches(sentences: Sentence[], options: PlanOptions): BatchPlan[] {
  const batches: BatchPlan[] = [];
  let current: BatchPlan | null = null;

  for (const sentence of sentences) {
    const len = sentence.text.length;
    if (
      current &&
      (current.sentenceIds.length >= options.maxSentences ||
        current.charCount + len > options.maxChars)
    ) {
      batches.push(current);
      current = null;
    }
    if (!current) {
      current = { id: batches.length, sentenceIds: [], charCount: 0 };
    }
    current.sentenceIds.push(sentence.id);
    current.charCount += len;
  }
  if (current) batches.push(current);
  return batches;
}

export interface BatchContext {
  previous: ContextPair[];
  next: string[];
}

/**
 * Build prompt context for a batch: recent previous sentences (with already
 * known translations when available) and a short source look-ahead.
 */
export function buildBatchContext(
  sentences: Sentence[],
  sentenceIds: number[],
  translated: Map<number, string>,
): BatchContext {
  if (sentenceIds.length === 0) return { previous: [], next: [] };
  const firstId = sentenceIds[0]!;
  const lastId = sentenceIds[sentenceIds.length - 1]!;
  const firstIndex = sentences.findIndex((s) => s.id === firstId);
  const lastIndex = sentences.findIndex((s) => s.id === lastId);
  if (firstIndex < 0 || lastIndex < 0) return { previous: [], next: [] };

  const previous: ContextPair[] = sentences
    .slice(Math.max(0, firstIndex - CONTEXT_LIMITS.maxPreviousPairs), firstIndex)
    .map((s) => {
      const tgt = translated.get(s.id);
      return tgt ? { src: s.text, tgt } : { src: s.text };
    });

  const next: string[] = sentences
    .slice(lastIndex + 1, lastIndex + 1 + CONTEXT_LIMITS.maxLookahead)
    .map((s) => s.text);

  return { previous, next };
}
