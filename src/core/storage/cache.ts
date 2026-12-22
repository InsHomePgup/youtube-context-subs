import { CACHE_MAX_ENTRIES, STORAGE_KEYS } from '@/shared/constants';
import type { TranslateItem } from '@/shared/types';

export interface KeyValueStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

interface CacheRecord {
  at: number;
  items: TranslateItem[];
  scope: string;
}

type CacheMap = Record<string, CacheRecord>;

function isValidRecord(value: unknown): value is CacheRecord {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.at === 'number' &&
    typeof r.scope === 'string' &&
    Array.isArray(r.items) &&
    r.items.every(
      (it: unknown) =>
        !!it &&
        typeof it === 'object' &&
        'id' in it &&
        typeof it.id === 'number' &&
        'text' in it &&
        typeof it.text === 'string',
    )
  );
}

/**
 * Small bounded LRU-ish cache persisted in chrome.storage.local.
 * All access goes through the background service worker.
 */
export class TranslationCache {
  private entries: CacheMap | null = null;
  private loading: Promise<void> | null = null;
  private chain: Promise<void> = Promise.resolve();
  private readonly storage: KeyValueStorage;

  constructor(
    private readonly maxEntries = CACHE_MAX_ENTRIES,
    storage?: KeyValueStorage,
  ) {
    this.storage =
      storage ??
      ({
        get: (key) => chrome.storage.local.get(key),
        set: (items) => chrome.storage.local.set(items),
      } satisfies KeyValueStorage);
  }

  private async ensureLoaded(): Promise<void> {
    if (this.entries) return;
    if (!this.loading) {
      this.loading = (async () => {
        try {
          const stored = await this.storage.get(STORAGE_KEYS.cache);
          const raw = stored[STORAGE_KEYS.cache];
          const map: CacheMap = {};
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
              if (isValidRecord(value)) map[key] = value;
            }
          }
          this.entries = map;
        } catch {
          this.entries = {};
        }
      })();
    }
    await this.loading;
  }

  private prune(): void {
    if (!this.entries) return;
    const keys = Object.keys(this.entries);
    if (keys.length <= this.maxEntries) return;
    keys.sort((a, b) => this.entries![a]!.at - this.entries![b]!.at);
    for (const key of keys.slice(0, keys.length - this.maxEntries)) {
      delete this.entries[key];
    }
  }

  private persist(): Promise<void> {
    this.chain = this.chain.then(async () => {
      if (!this.entries) return;
      try {
        await this.storage.set({ [STORAGE_KEYS.cache]: this.entries });
      } catch {
        // Storage quota exceeded: drop the oldest half and try once more.
        const keys = Object.keys(this.entries).sort(
          (a, b) => this.entries![a]!.at - this.entries![b]!.at,
        );
        for (const key of keys.slice(0, Math.ceil(keys.length / 2))) {
          delete this.entries[key];
        }
        try {
          await this.storage.set({ [STORAGE_KEYS.cache]: this.entries });
        } catch {
          /* give up silently; the cache is an optimization */
        }
      }
    });
    return this.chain;
  }

  async get(key: string): Promise<TranslateItem[] | undefined> {
    await this.ensureLoaded();
    const hit = this.entries![key];
    if (!hit) return undefined;
    return hit.items.map((it) => ({ ...it }));
  }

  async set(key: string, items: TranslateItem[], scope: string): Promise<void> {
    await this.ensureLoaded();
    this.entries![key] = {
      at: Date.now(),
      scope,
      items: items.map((it) => ({ ...it })),
    };
    this.prune();
    await this.persist();
  }

  async clear(scopePrefix?: string): Promise<number> {
    await this.ensureLoaded();
    let removed = 0;
    for (const [key, record] of Object.entries(this.entries!)) {
      if (!scopePrefix || record.scope.startsWith(scopePrefix)) {
        delete this.entries![key];
        removed += 1;
      }
    }
    if (removed > 0) await this.persist();
    return removed;
  }

  async stats(): Promise<{ entries: number }> {
    await this.ensureLoaded();
    return { entries: Object.keys(this.entries!).length };
  }
}
