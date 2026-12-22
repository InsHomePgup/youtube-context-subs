import { BRIDGE_SOURCE } from '@/shared/constants';
import { BRIDGE_TYPES } from '@/shared/messages';

interface Envelope {
  source: string;
  type: string;
  payload?: unknown;
  requestId?: string;
}

function isEnvelope(value: unknown): value is Envelope {
  return (
    !!value &&
    typeof value === 'object' &&
    'source' in value &&
    value.source === BRIDGE_SOURCE &&
    'type' in value &&
    typeof value.type === 'string'
  );
}

type Handler = (payload: unknown) => void;

/** Isolated-world side of the window.postMessage bridge to src/inject. */
export class InjectBridge {
  private handlers = new Map<string, Set<Handler>>();
  private pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: number }
  >();
  private seq = 0;
  private started = false;

  start(): void {
    if (this.started) return;
    this.started = true;
    window.addEventListener('message', this.onMessage);
    this.emit('CONTENT_READY');
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    window.removeEventListener('message', this.onMessage);
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('bridge stopped'));
    }
    this.pending.clear();
  }

  on(type: string, handler: Handler): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler);
    return () => set!.delete(handler);
  }

  private emit(type: string, payload?: unknown, requestId?: string): void {
    window.postMessage(
      { source: BRIDGE_SOURCE, type, payload, requestId } satisfies Envelope,
      window.location.origin,
    );
  }

  command<T = unknown>(
    action: string,
    extra?: Record<string, unknown>,
    timeoutMs = 4000,
  ): Promise<T> {
    const requestId = `cmd_${Date.now()}_${this.seq++}`;
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    const timer = window.setTimeout(() => {
      this.pending.delete(requestId);
      reject(new Error(`inject command timeout: ${action}`));
    }, timeoutMs);
    this.pending.set(requestId, {
      resolve: (value) => resolve(value as T),
      reject,
      timer,
    });
    this.emit(BRIDGE_TYPES.command, { action, ...extra }, requestId);
    return promise;
  }

  private onMessage = (event: MessageEvent): void => {
    if (event.source !== window) return;
    if (event.origin !== window.location.origin) return;
    if (!isEnvelope(event.data)) return;
    const env = event.data;

    if (env.type === BRIDGE_TYPES.commandResult && env.requestId) {
      const entry = this.pending.get(env.requestId);
      if (entry) {
        clearTimeout(entry.timer);
        this.pending.delete(env.requestId);
        entry.resolve(env.payload);
      }
    }

    const set = this.handlers.get(env.type);
    if (set) {
      for (const handler of set) handler(env.payload);
    }
  };
}
