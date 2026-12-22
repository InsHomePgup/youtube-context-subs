/**
 * Watches YouTube's own caption DOM and emits stable source lines.
 * Used only as a last-resort fallback when /api/timedtext cannot be obtained.
 */
export class DomCaptionWatcher {
  private observer: MutationObserver | null = null;
  private debounceTimer = 0;
  private maxWaitTimer = 0;
  private lastEmitted = '';
  private lastRaw = '';

  constructor(
    private readonly onLine: (text: string) => void,
    private readonly onFirstLine?: () => void,
  ) {}

  start(): void {
    const root = document.getElementById('movie_player') ?? document.documentElement;
    this.observer = new MutationObserver(() => this.schedule());
    this.observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    this.schedule();
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    window.clearTimeout(this.debounceTimer);
    window.clearTimeout(this.maxWaitTimer);
    this.debounceTimer = 0;
    this.maxWaitTimer = 0;
  }

  private readText(): string {
    const segments = Array.from(document.querySelectorAll('.ytp-caption-segment'));
    if (segments.length > 0) {
      return segments
        .map((el) => el.textContent?.trim() ?? '')
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
    }
    const container = document.querySelector('.ytp-caption-window-container');
    return (container?.textContent ?? '').replace(/\s+/g, ' ').trim();
  }

  private schedule(): void {
    const raw = this.readText();
    if (!raw || raw === this.lastRaw) return;
    this.lastRaw = raw;
    window.clearTimeout(this.debounceTimer);

    const growing = this.lastEmitted !== '' && raw.startsWith(this.lastEmitted);
    const delay = growing ? 800 : 350;
    this.debounceTimer = window.setTimeout(() => this.flush(), delay);

    if (growing && this.maxWaitTimer === 0) {
      this.maxWaitTimer = window.setTimeout(() => {
        this.maxWaitTimer = 0;
        this.flush();
      }, 2600);
    }
  }

  private flush(): void {
    window.clearTimeout(this.debounceTimer);
    this.debounceTimer = 0;
    window.clearTimeout(this.maxWaitTimer);
    this.maxWaitTimer = 0;

    const text = this.readText();
    if (!text || text === this.lastEmitted) return;
    const first = this.lastEmitted === '';
    this.lastEmitted = text;
    this.onLine(text);
    if (first) this.onFirstLine?.();
  }
}
