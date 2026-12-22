import { buildBatchContext } from '@/core/captions/batch';
import { findActiveSentenceIndex } from '@/core/captions/clean';
import type {
  ContextPair,
  Sentence,
  TranslateBatchPayload,
  TranslateErrorCode,
  TranslateItem,
  VideoMeta,
} from '@/shared/types';
import { TranslateError } from './client';

export interface SchedulerOptions {
  sentences: Sentence[];
  targetLang: string;
  sourceLang?: string;
  video?: VideoMeta;
  glossary?: Record<string, string>;
  contextEnabled: boolean;
  prefetchAheadBatches: number;
  concurrency: number;
  scope?: string;
  batch: { maxSentences: number; maxChars: number };
  translate: (payload: TranslateBatchPayload) => Promise<TranslateItem[]>;
  onUpdate?: () => void;
  onError?: (message: string, code: TranslateErrorCode) => void;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
}

interface Task {
  id: number;
  sentenceIds: number[];
  state: 'pending' | 'inflight' | 'done' | 'error';
  attempts: number;
  error?: string;
  errorCode?: TranslateErrorCode;
}

const RETRYABLE: Record<TranslateErrorCode, boolean> = {
  missing_config: false,
  permission: false,
  auth: false,
  rate_limit: true,
  quota: false,
  context_length: false,
  invalid_request: false,
  not_found: false,
  server: true,
  network: true,
  timeout: true,
  invalid_response: true,
  cancelled: false,
  other: false,
};

/**
 * Translates sentence batches around the current playhead.
 *
 * - Current batch first, then up to `prefetchAheadBatches` ahead.
 * - Each request carries previous translated lines and source look-ahead.
 * - Transient failures retry with exponential backoff; oversized batches split.
 * - Auth / quota / config errors halt the scheduler until explicitly retried.
 */
export class TranslationScheduler {
  private readonly sentences: Sentence[];
  private readonly sentenceById = new Map<number, Sentence>();
  private readonly translated = new Map<number, string>();
  private tasks: Task[] = [];
  private nextTaskId = 0;
  private readonly forced = new Set<number>();
  private active = 0;
  private stopped = false;
  private halted = false;
  private prefetchAll = false;
  private playhead = 0;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;

  constructor(private readonly opts: SchedulerOptions) {
    this.sentences = opts.sentences;
    for (const s of opts.sentences) this.sentenceById.set(s.id, s);
    this.sleep =
      opts.sleep ??
      ((ms) => {
        const { promise, resolve } = Promise.withResolvers<void>();
        setTimeout(resolve, ms);
        return promise;
      });
    this.maxRetries = opts.maxRetries ?? 2;
    this.buildInitialTasks();
  }

  private buildInitialTasks(): void {
    const { maxSentences, maxChars } = this.opts.batch;
    let current: Task | null = null;
    let chars = 0;
    for (const sentence of this.sentences) {
      const len = sentence.text.length;
      if (
        current &&
        (current.sentenceIds.length >= maxSentences || chars + len > maxChars)
      ) {
        this.tasks.push(current);
        current = null;
      }
      if (!current) {
        current = { id: this.nextTaskId++, sentenceIds: [], state: 'pending', attempts: 0 };
        chars = 0;
      }
      current.sentenceIds.push(sentence.id);
      chars += len;
    }
    if (current) this.tasks.push(current);
  }

  getTranslatedMap(): ReadonlyMap<number, string> {
    return this.translated;
  }

  getProgress(): { translated: number; total: number; tasksDone: number; tasksTotal: number } {
    let tasksDone = 0;
    for (const t of this.tasks) if (t.state === 'done') tasksDone += 1;
    return {
      translated: this.translated.size,
      total: this.sentences.length,
      tasksDone,
      tasksTotal: this.tasks.length,
    };
  }

  start(): void {
    this.stopped = false;
    this.pump();
  }

  stop(): void {
    this.stopped = true;
  }

  setPlayhead(timeSec: number): void {
    this.playhead = timeSec;
    if (!this.stopped) this.pump();
  }

  prefetchAllBatches(): void {
    this.prefetchAll = true;
    this.pump();
  }

  retryFailed(): void {
    for (const task of this.tasks) {
      if (task.state === 'error') {
        task.state = 'pending';
        task.attempts = 0;
        task.error = undefined;
        task.errorCode = undefined;
        this.forced.add(task.id);
      }
    }
    this.halted = false;
    this.pump();
  }

  private notify(): void {
    this.opts.onUpdate?.();
  }

  private pump(): void {
    if (this.stopped || this.halted) return;
    let started = false;
    while (this.active < Math.max(1, this.opts.concurrency)) {
      const next = this.pickNextTask();
      if (!next) break;
      this.startTask(next);
      started = true;
    }
    if (started) this.notify();
  }

  private pickNextTask(): Task | undefined {
    if (this.forced.size > 0) {
      for (const task of this.tasks) {
        if (task.state === 'pending' && this.forced.has(task.id)) return task;
      }
    }
    if (this.prefetchAll) {
      return this.tasks.find((t) => t.state === 'pending');
    }
    const currentIndex = this.currentTaskIndex();
    if (currentIndex < 0) return undefined;
    const last = Math.min(this.tasks.length - 1, currentIndex + this.opts.prefetchAheadBatches);
    for (let i = currentIndex; i <= last; i++) {
      const task = this.tasks[i]!;
      if (task.state === 'pending') return task;
    }
    return undefined;
  }

  private currentTaskIndex(): number {
    const active = findActiveSentenceIndex(this.sentences, this.playhead);
    let targetSentenceId: number | undefined;
    if (active >= 0) {
      targetSentenceId = this.sentences[active]!.id;
    } else {
      const upcoming = this.sentences.find((s) => s.start > this.playhead);
      targetSentenceId = upcoming?.id ?? this.sentences[this.sentences.length - 1]?.id;
    }
    if (targetSentenceId === undefined) return -1;
    return this.tasks.findIndex((t) => t.sentenceIds.includes(targetSentenceId!));
  }

  private buildPayload(task: Task): TranslateBatchPayload {
    const items: TranslateItem[] = [];
    for (const id of task.sentenceIds) {
      const sentence = this.sentenceById.get(id);
      if (sentence) items.push({ id, text: sentence.text });
    }

    const payload: TranslateBatchPayload = {
      targetLang: this.opts.targetLang,
      items,
    };
    if (this.opts.scope) payload.scope = this.opts.scope;
    if (this.opts.sourceLang) payload.sourceLang = this.opts.sourceLang;

    if (this.opts.contextEnabled) {
      const video = this.opts.video;
      if (
        video &&
        (video.title || video.channel || video.description)
      ) {
        payload.video = video;
      }
      if (this.opts.glossary && Object.keys(this.opts.glossary).length > 0) {
        payload.glossary = this.opts.glossary;
      }
      const ctx = buildBatchContext(this.sentences, task.sentenceIds, this.translated);
      const previous: ContextPair[] = ctx.previous;
      payload.previous = previous;
      payload.next = ctx.next;
    }
    return payload;
  }

  private applyResult(task: Task, items: TranslateItem[]): void {
    const byId = new Map<number, string>();
    for (const item of items) {
      if (item && typeof item.id === 'number' && typeof item.text === 'string' && item.text) {
        byId.set(item.id, item.text);
      }
    }
    const missing = task.sentenceIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw new TranslateError(
        `模型返回缺少 ${missing.length} 条翻译（id: ${missing.slice(0, 5).join(', ')}）`,
        'invalid_response',
      );
    }
    for (const id of task.sentenceIds) {
      this.translated.set(id, byId.get(id)!);
    }
  }

  private splitTask(task: Task): void {
    const idx = this.tasks.indexOf(task);
    if (idx < 0) return;
    const ids = task.sentenceIds;
    const mid = Math.ceil(ids.length / 2);
    if (mid <= 0 || mid >= ids.length) return;
    const first: Task = {
      id: this.nextTaskId++,
      sentenceIds: ids.slice(0, mid),
      state: 'pending',
      attempts: 0,
    };
    const second: Task = {
      id: this.nextTaskId++,
      sentenceIds: ids.slice(mid),
      state: 'pending',
      attempts: 0,
    };
    this.tasks.splice(idx, 1, first, second);
  }

  private startTask(task: Task): void {
    task.state = 'inflight';
    task.attempts += 1;
    this.active += 1;

    void (async () => {
      try {
        const payload = this.buildPayload(task);
        const items = await this.opts.translate(payload);
        this.applyResult(task, items);
        task.state = 'done';
        this.forced.delete(task.id);
      } catch (err) {
        const code: TranslateErrorCode = err instanceof TranslateError ? err.code : 'other';
        const message = err instanceof Error ? err.message : String(err);

        if (code === 'context_length' && task.sentenceIds.length > 1) {
          this.splitTask(task);
        } else if (
          code === 'invalid_response' &&
          task.sentenceIds.length > 1 &&
          task.attempts === 1
        ) {
          this.splitTask(task);
        } else if (RETRYABLE[code] && task.attempts <= this.maxRetries) {
          const delay = Math.min(8000, 700 * 2 ** (task.attempts - 1)) + Math.floor(Math.random() * 200);
          await this.sleep(delay);
          if (!this.stopped) task.state = 'pending';
        } else {
          task.state = 'error';
          task.error = message;
          task.errorCode = code;
          this.forced.delete(task.id);
          if (!RETRYABLE[code]) this.halted = true;
          this.opts.onError?.(message, code);
        }
      } finally {
        this.active -= 1;
        this.notify();
        if (!this.stopped) this.pump();
      }
    })();
  }
}
