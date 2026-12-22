import { describe, expect, it } from 'vitest';
import { buildBatchContext, planBatches } from '@/core/captions/batch';
import type { Sentence } from '@/shared/types';

function sentences(...texts: string[]): Sentence[] {
  return texts.map((text, i) => ({
    id: i,
    start: i * 5,
    end: i * 5 + 4,
    text,
  }));
}

describe('planBatches', () => {
  it('groups by maxSentences', () => {
    const s = sentences('a', 'b', 'c', 'd', 'e');
    const batches = planBatches(s, { maxSentences: 2, maxChars: 1000 });
    expect(batches.map((b) => b.sentenceIds)).toEqual([[0, 1], [2, 3], [4]]);
    expect(batches.map((b) => b.id)).toEqual([0, 1, 2]);
  });

  it('splits when adding a sentence exceeds maxChars', () => {
    const s = sentences('aaaa', 'bbbb', 'cc', 'dddd');
    const batches = planBatches(s, { maxSentences: 10, maxChars: 8 });
    expect(batches.map((b) => b.sentenceIds)).toEqual([[0, 1], [2, 3]]);
    expect(batches[0]!.charCount).toBe(8);
  });

  it('keeps a single oversized sentence in its own batch', () => {
    const s = sentences('x'.repeat(50), 'y');
    const batches = planBatches(s, { maxSentences: 10, maxChars: 10 });
    expect(batches.map((b) => b.sentenceIds)).toEqual([[0], [1]]);
  });

  it('returns no batches for empty input', () => {
    expect(planBatches([], { maxSentences: 5, maxChars: 100 })).toEqual([]);
  });
});

describe('buildBatchContext', () => {
  const s = sentences('zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven');
  const translated = new Map<number, string>([
    [0, '零'],
    [1, '一'],
    [3, '三'],
  ]);

  it('includes translated previous sentences and source look-ahead', () => {
    const ctx = buildBatchContext(s, [4, 5], translated);
    expect(ctx.previous).toEqual([
      { src: 'zero', tgt: '零' },
      { src: 'one', tgt: '一' },
      { src: 'two' },
      { src: 'three', tgt: '三' },
    ]);
    expect(ctx.next).toEqual(['six', 'seven']);
  });

  it('caps previous at 4 and look-ahead at 3', () => {
    const many = sentences('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j');
    const ctx = buildBatchContext(many, [7], new Map());
    expect(ctx.previous.map((p) => p.src)).toEqual(['d', 'e', 'f', 'g']);
    expect(ctx.next).toEqual(['i', 'j']);
  });

  it('handles first and last batches', () => {
    const first = buildBatchContext(s, [0, 1], translated);
    expect(first.previous).toEqual([]);
    expect(first.next).toEqual(['two', 'three', 'four']);

    const last = buildBatchContext(s, [6, 7], translated);
    expect(last.previous.map((p) => p.src)).toEqual(['two', 'three', 'four', 'five']);
    expect(last.next).toEqual([]);
  });

  it('returns empty context for unknown ids', () => {
    expect(buildBatchContext(s, [999], translated)).toEqual({ previous: [], next: [] });
    expect(buildBatchContext(s, [], translated)).toEqual({ previous: [], next: [] });
  });
});
