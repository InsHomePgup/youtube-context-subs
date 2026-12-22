import { describe, expect, it, vi } from 'vitest';
import { TranslationCache, type KeyValueStorage } from '@/core/storage/cache';

function memoryStorage(): KeyValueStorage & { dump(): Record<string, unknown> } {
  let data: Record<string, unknown> = {};
  return {
    async get(key: string) {
      return { [key]: data[key] };
    },
    async set(items: Record<string, unknown>) {
      data = { ...data, ...items };
    },
    dump() {
      return data;
    },
  };
}

describe('TranslationCache', () => {
  it('stores and returns copies of translation items', async () => {
    const cache = new TranslationCache(10, memoryStorage());
    await cache.set('k', [{ id: 0, text: '你好' }], 'vid|en');
    const first = await cache.get('k');
    expect(first).toEqual([{ id: 0, text: '你好' }]);
    first![0]!.text = 'mutated';
    expect(await cache.get('k')).toEqual([{ id: 0, text: '你好' }]);
  });

  it('prunes the oldest entries beyond maxEntries', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const cache = new TranslationCache(2, memoryStorage());
      await cache.set('a', [{ id: 0, text: 'A' }], 's1');
      vi.advanceTimersByTime(1000);
      await cache.set('b', [{ id: 0, text: 'B' }], 's1');
      vi.advanceTimersByTime(1000);
      await cache.set('c', [{ id: 0, text: 'C' }], 's2');
      expect(await cache.get('a')).toBeUndefined();
      expect(await cache.get('b')).toBeDefined();
      expect(await cache.get('c')).toBeDefined();
      expect((await cache.stats()).entries).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears entries by scope prefix or everything', async () => {
    const cache = new TranslationCache(10, memoryStorage());
    await cache.set('k1', [{ id: 0, text: '1' }], 'vidA|en');
    await cache.set('k2', [{ id: 0, text: '2' }], 'vidA|ja');
    await cache.set('k3', [{ id: 0, text: '3' }], 'vidB|en');

    expect(await cache.clear('vidA|')).toBe(2);
    expect(await cache.get('k1')).toBeUndefined();
    expect(await cache.get('k3')).toBeDefined();

    expect(await cache.clear()).toBe(1);
    expect(await cache.stats()).toEqual({ entries: 0 });
  });

  it('persists across instances using the same storage', async () => {
    const storage = memoryStorage();
    const first = new TranslationCache(10, storage);
    await first.set('k', [{ id: 3, text: '三' }], 'scope');
    const second = new TranslationCache(10, storage);
    expect(await second.get('k')).toEqual([{ id: 3, text: '三' }]);
  });

  it('ignores corrupted stored records', async () => {
    const storage = memoryStorage();
    await storage.set({
      'ytcs:cache': {
        good: { at: 1, scope: 's', items: [{ id: 0, text: 'ok' }] },
        bad: { at: 1, scope: 's', items: [{ id: 'nope' }] },
        worse: 'string',
      },
    });
    const cache = new TranslationCache(10, storage);
    expect(await cache.get('good')).toEqual([{ id: 0, text: 'ok' }]);
    expect(await cache.get('bad')).toBeUndefined();
    expect(await cache.get('worse')).toBeUndefined();
  });
});
