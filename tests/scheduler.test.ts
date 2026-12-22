import { describe, expect, it } from 'vitest';
import { TranslateError } from '@/core/translate/client';
import { TranslationScheduler } from '@/core/translate/scheduler';
import type {
  Sentence,
  TranslateBatchPayload,
  TranslateItem,
} from '@/shared/types';

function sentences(count: number): Sentence[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i,
    start: i * 10,
    end: i * 10 + 8,
    text: `sentence-${i}`,
  }));
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

/** Yield through pending microtasks (the scheduler uses no real timers here). */
async function flush(times = 20): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

function translatedItems(payload: TranslateBatchPayload): TranslateItem[] {
  return payload.items.map((it) => ({ id: it.id, text: `T:${it.text}` }));
}

describe('TranslationScheduler', () => {
  it('translates the current batch first and prefetches only within the ahead window', async () => {
    const s = sentences(6);
    const requests: TranslateBatchPayload[] = [];
    const pending: Deferred<TranslateItem[]>[] = [];
    const scheduler = new TranslationScheduler({
      sentences: s,
      targetLang: 'zh-CN',
      contextEnabled: false,
      prefetchAheadBatches: 1,
      concurrency: 1,
      batch: { maxSentences: 2, maxChars: 1000 },
      translate: (payload) => {
        requests.push(payload);
        const deferred = Promise.withResolvers<TranslateItem[]>();
        pending.push(deferred);
        return deferred.promise;
      },
    });

    scheduler.setPlayhead(25); // sentence 2 → batch [2,3]
    expect(requests).toHaveLength(1);
    expect(requests[0]!.items.map((it) => it.id)).toEqual([2, 3]);

    pending[0]!.resolve(translatedItems(requests[0]!));
    await flush();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.items.map((it) => it.id)).toEqual([4, 5]);

    pending[1]!.resolve(translatedItems(requests[1]!));
    await flush();
    expect(requests).toHaveLength(2); // batch 0 is outside the window
    expect(scheduler.getTranslatedMap().get(3)).toBe('T:sentence-3');
    expect(scheduler.getProgress().translated).toBe(4);
    scheduler.stop();
  });

  it('retargets immediately after a seek once the in-flight request finishes', async () => {
    const s = sentences(6);
    const requests: TranslateBatchPayload[] = [];
    const pending: Deferred<TranslateItem[]>[] = [];
    const scheduler = new TranslationScheduler({
      sentences: s,
      targetLang: 'zh-CN',
      contextEnabled: false,
      prefetchAheadBatches: 0,
      concurrency: 1,
      batch: { maxSentences: 2, maxChars: 1000 },
      translate: (payload) => {
        requests.push(payload);
        const deferred = Promise.withResolvers<TranslateItem[]>();
        pending.push(deferred);
        return deferred.promise;
      },
    });

    scheduler.setPlayhead(25);
    expect(requests[0]!.items.map((it) => it.id)).toEqual([2, 3]);

    scheduler.setPlayhead(5); // seek back to batch 0 while batch 1 is in flight
    pending[0]!.resolve(translatedItems(requests[0]!));
    await flush();

    expect(requests).toHaveLength(2);
    expect(requests[1]!.items.map((it) => it.id)).toEqual([0, 1]);
    pending[1]!.resolve(translatedItems(requests[1]!));
    await flush();
    scheduler.stop();
  });

  it('passes previous translations, look-ahead, video meta and glossary as context', async () => {
    const s = sentences(4);
    const requests: TranslateBatchPayload[] = [];
    const scheduler = new TranslationScheduler({
      sentences: s,
      targetLang: 'zh-CN',
      sourceLang: 'en',
      video: { title: 'Video', channel: 'Chan', description: 'Desc' },
      glossary: { agent: '智能体' },
      contextEnabled: true,
      prefetchAheadBatches: 1,
      concurrency: 1,
      batch: { maxSentences: 2, maxChars: 1000 },
      scope: 'vid|en',
      translate: async (payload) => {
        requests.push(payload);
        return translatedItems(payload);
      },
    });

    scheduler.setPlayhead(0);
    await flush();

    expect(requests).toHaveLength(2);

    const first = requests[0]!;
    expect(first.scope).toBe('vid|en');
    expect(first.sourceLang).toBe('en');
    expect(first.video).toEqual({ title: 'Video', channel: 'Chan', description: 'Desc' });
    expect(first.glossary).toEqual({ agent: '智能体' });
    expect(first.previous).toEqual([]);
    expect(first.next).toEqual(['sentence-2', 'sentence-3']);

    const second = requests[1]!;
    expect(second.items.map((it) => it.id)).toEqual([2, 3]);
    expect(second.previous).toEqual([
      { src: 'sentence-0', tgt: 'T:sentence-0' },
      { src: 'sentence-1', tgt: 'T:sentence-1' },
    ]);
    expect(second.next).toEqual([]);
    expect(scheduler.getProgress().translated).toBe(4);
    scheduler.stop();
  });

  it('omits all context fields when context is disabled', async () => {
    const requests: TranslateBatchPayload[] = [];
    const scheduler = new TranslationScheduler({
      sentences: sentences(2),
      targetLang: 'zh-CN',
      video: { title: 'Video' },
      glossary: { a: 'b' },
      contextEnabled: false,
      prefetchAheadBatches: 0,
      concurrency: 1,
      batch: { maxSentences: 2, maxChars: 1000 },
      translate: async (payload) => {
        requests.push(payload);
        return translatedItems(payload);
      },
    });
    scheduler.setPlayhead(0);
    await flush();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.video).toBeUndefined();
    expect(requests[0]!.glossary).toBeUndefined();
    expect(requests[0]!.previous).toBeUndefined();
    expect(requests[0]!.next).toBeUndefined();
    scheduler.stop();
  });

  it('retries transient errors and succeeds', async () => {
    let calls = 0;
    const errors: string[] = [];
    const scheduler = new TranslationScheduler({
      sentences: sentences(2),
      targetLang: 'zh-CN',
      contextEnabled: false,
      prefetchAheadBatches: 0,
      concurrency: 1,
      batch: { maxSentences: 2, maxChars: 1000 },
      maxRetries: 2,
      sleep: async () => {},
      translate: async (payload) => {
        calls += 1;
        if (calls === 1) throw new TranslateError('busy', 'rate_limit');
        return translatedItems(payload);
      },
      onError: (message) => errors.push(message),
    });
    scheduler.setPlayhead(0);
    await flush();
    expect(calls).toBe(2);
    expect(errors).toEqual([]);
    expect(scheduler.getProgress().translated).toBe(2);
    scheduler.stop();
  });

  it('splits a batch in half when the model context is too long', async () => {
    const requestSizes: number[] = [];
    const scheduler = new TranslationScheduler({
      sentences: sentences(4),
      targetLang: 'zh-CN',
      contextEnabled: false,
      prefetchAheadBatches: 1,
      concurrency: 1,
      batch: { maxSentences: 4, maxChars: 1000 },
      sleep: async () => {},
      translate: async (payload) => {
        requestSizes.push(payload.items.length);
        if (payload.items.length > 2) {
          throw new TranslateError('too long', 'context_length');
        }
        return translatedItems(payload);
      },
    });
    scheduler.setPlayhead(0);
    await flush(8);
    expect(requestSizes).toEqual([4, 2, 2]);
    expect(scheduler.getProgress().translated).toBe(4);
    expect(scheduler.getProgress().total).toBe(4);
    scheduler.stop();
  });

  it('halts on non-retryable errors and can be retried after fixing the config', async () => {
    let mode: 'fail' | 'ok' = 'fail';
    let calls = 0;
    const errors: string[] = [];
    const scheduler = new TranslationScheduler({
      sentences: sentences(4),
      targetLang: 'zh-CN',
      contextEnabled: false,
      prefetchAheadBatches: 2,
      concurrency: 1,
      batch: { maxSentences: 2, maxChars: 1000 },
      maxRetries: 2,
      sleep: async () => {},
      translate: async (payload) => {
        calls += 1;
        if (mode === 'fail') throw new TranslateError('bad key', 'auth');
        return translatedItems(payload);
      },
      onError: (message) => errors.push(message),
    });
    scheduler.setPlayhead(0);
    await flush();
    expect(calls).toBe(1);
    expect(errors).toEqual(['bad key']);
    expect(scheduler.getProgress().translated).toBe(0);

    mode = 'ok';
    scheduler.retryFailed();
    await flush(10);
    expect(calls).toBeGreaterThan(1);
    expect(scheduler.getProgress().translated).toBe(4);
    scheduler.stop();
  });

  it('prefetches remaining batches in order when prefetch-all is requested', async () => {
    const requests: TranslateBatchPayload[] = [];
    const scheduler = new TranslationScheduler({
      sentences: sentences(6),
      targetLang: 'zh-CN',
      contextEnabled: false,
      prefetchAheadBatches: 0,
      concurrency: 1,
      batch: { maxSentences: 2, maxChars: 1000 },
      translate: async (payload) => {
        requests.push(payload);
        return translatedItems(payload);
      },
    });
    scheduler.setPlayhead(95); // last sentence → last batch only
    await flush();
    expect(requests.map((r) => r.items.map((it) => it.id))).toEqual([[4, 5]]);

    scheduler.prefetchAllBatches();
    await flush(10);
    expect(requests.map((r) => r.items.map((it) => it.id))).toEqual([
      [4, 5],
      [0, 1],
      [2, 3],
    ]);
    expect(scheduler.getProgress().translated).toBe(6);
    scheduler.stop();
  });
});
