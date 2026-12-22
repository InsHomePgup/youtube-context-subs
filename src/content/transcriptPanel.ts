import type { DisplaySettings, Sentence } from '@/shared/types';

export interface TranscriptPanelHandlers {
  onSeek: (timeSec: number) => void;
  onTranslateAll: () => void;
  onClose: () => void;
}

interface Row {
  sentence: Sentence;
  el: HTMLDivElement;
  tgtEl: HTMLDivElement;
}

type ShadowRootWithSelection = ShadowRoot & {
  getSelection?: () => Selection | null;
};

const HOST_ID = 'ytcs-transcript-root';

const PANEL_CSS = `
:host { all: initial; }
.panel {
  position: absolute;
  top: 10px;
  right: 10px;
  bottom: 64px;
  width: min(420px, 46%);
  display: flex;
  flex-direction: column;
  background: rgba(16, 16, 21, 0.92);
  color: #f2f2f5;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  box-shadow: 0 10px 34px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  font-family: "YouTube Noto", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 14px;
  line-height: 1.5;
  overflow: hidden;
  pointer-events: auto;
}
.head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.04);
  flex: none;
}
.title { font-weight: 650; font-size: 13px; white-space: nowrap; }
.progress {
  color: #a9a9b6;
  font-size: 11px;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.btn {
  all: unset;
  cursor: pointer;
  padding: 3px 8px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.1);
  font-size: 11px;
  color: #f2f2f5;
  white-space: nowrap;
}
.btn:hover:not(:disabled) { background: rgba(255, 255, 255, 0.2); }
.btn:disabled { opacity: 0.45; cursor: default; }
.btn.paused { background: rgba(111, 141, 255, 0.9); color: #0e1020; font-weight: 600; }
.close { padding: 3px 7px; font-size: 14px; line-height: 1; }
.list {
  position: relative;
  flex: 1;
  overflow-y: auto;
  padding: 6px 0;
  scrollbar-width: thin;
  user-select: text;
}
.list::-webkit-scrollbar { width: 6px; }
.list::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.22); border-radius: 3px; }
.item {
  display: flex;
  gap: 8px;
  padding: 6px 10px 6px 8px;
  border-left: 3px solid transparent;
  cursor: pointer;
}
.item:hover { background: rgba(255, 255, 255, 0.05); }
.item.active { background: rgba(111, 141, 255, 0.18); border-left-color: #6f8dff; }
.time {
  flex: none;
  width: 38px;
  font-size: 10px;
  color: #8d8d9b;
  padding-top: 3px;
  font-variant-numeric: tabular-nums;
}
.body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.src {
  font-size: calc(var(--tp-tgt-size, 16px) * 0.84);
  color: #c9c9d4;
  opacity: 0.92;
  overflow-wrap: anywhere;
}
.tgt {
  font-size: var(--tp-tgt-size, 16px);
  color: #ffffff;
  overflow-wrap: anywhere;
}
.tgt:empty { display: none; }
.empty {
  padding: 28px 16px;
  text-align: center;
  color: #a9a9b6;
  font-size: 12px;
  line-height: 1.6;
}
.empty.hidden { display: none; }
`;

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Article-style transcript panel mounted over the YouTube player.
 * Shows the full source transcript and fills translations as they arrive.
 */
export class TranscriptPanel {
  private player: HTMLElement | null = null;
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private panelEl: HTMLDivElement | null = null;
  private listEl: HTMLDivElement | null = null;
  private progressEl: HTMLSpanElement | null = null;
  private followBtn: HTMLButtonElement | null = null;
  private translateBtn: HTMLButtonElement | null = null;
  private emptyEl: HTMLDivElement | null = null;

  private readonly rows = new Map<number, Row>();
  private readonly rendered = new Map<number, string>();
  private sentences: Sentence[] = [];
  private activeId: number | null = null;
  private follow = true;
  private visible = false;
  private emptyText = '正在读取字幕文稿…';
  private fontPx = 16;
  private suppressScrollUntil = 0;

  constructor(private readonly handlers: TranscriptPanelHandlers) {}

  attach(player: HTMLElement): void {
    if (this.player === player && this.host?.isConnected) return;
    this.host?.remove();
    this.player = player;

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText =
      'position:absolute;inset:0;pointer-events:none;z-index:64;display:none;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = PANEL_CSS;

    const panel = document.createElement('div');
    panel.className = 'panel';

    const head = document.createElement('div');
    head.className = 'head';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = '字幕文稿';
    const progress = document.createElement('span');
    progress.className = 'progress';
    const translateBtn = document.createElement('button');
    translateBtn.type = 'button';
    translateBtn.className = 'btn';
    translateBtn.textContent = '翻译全文';
    translateBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      this.handlers.onTranslateAll();
    });
    const followBtn = document.createElement('button');
    followBtn.type = 'button';
    followBtn.className = 'btn';
    followBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      this.handleFollowClick();
    });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', '关闭字幕文稿');
    closeBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      this.handlers.onClose();
    });
    head.append(title, progress, translateBtn, followBtn, closeBtn);

    const list = document.createElement('div');
    list.className = 'list';
    list.addEventListener('click', this.onListClick);
    list.addEventListener('scroll', this.onListScroll, { passive: true });

    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = this.emptyText;

    panel.append(head, list, empty);
    shadow.append(style, panel);
    host.addEventListener('click', (event) => event.stopPropagation());
    host.addEventListener('pointerdown', (event) => event.stopPropagation());
    host.addEventListener('wheel', (event) => event.stopPropagation(), { passive: true });
    player.appendChild(host);

    this.host = host;
    this.shadow = shadow;
    this.panelEl = panel;
    this.listEl = list;
    this.progressEl = progress;
    this.followBtn = followBtn;
    this.translateBtn = translateBtn;
    this.emptyEl = empty;

    this.applyFontSize();
    this.rebuildList();
    this.updateFollowButton();
    this.refreshVisibility();
  }

  isAttached(): boolean {
    return !!this.host?.isConnected && !!this.player?.isConnected;
  }

  applyDisplay(display: DisplaySettings): void {
    const next = Math.max(14, Math.min(20, Math.round(display.fontSize * 0.55)));
    if (next === this.fontPx) return;
    this.fontPx = next;
    this.applyFontSize();
  }

  private applyFontSize(): void {
    this.panelEl?.style.setProperty('--tp-tgt-size', `${this.fontPx}px`);
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    this.refreshVisibility();
    if (visible && this.follow) this.scrollToActive();
  }

  private refreshVisibility(): void {
    if (!this.host) return;
    this.host.style.display = this.visible ? 'block' : 'none';
  }

  setSentences(sentences: Sentence[]): void {
    this.sentences = sentences.map((s) => ({ ...s }));
    this.rendered.clear();
    if (this.activeId !== null && !this.sentences.some((s) => s.id === this.activeId)) {
      this.activeId = null;
    }
    this.rebuildList();
    if (this.visible && this.follow) this.scrollToActive();
  }

  appendSentence(sentence: Sentence): void {
    if (this.rows.has(sentence.id)) return;
    this.sentences.push({ ...sentence });
    if (!this.listEl) return;
    const row = this.createRow(sentence);
    if (this.activeId === sentence.id) row.el.classList.add('active');
    this.listEl.append(row.el);
    this.rows.set(sentence.id, row);
    this.refreshEmpty();
    if (this.visible && this.follow) this.scrollToActive();
  }

  private rebuildList(): void {
    if (!this.listEl) return;
    this.listEl.textContent = '';
    this.rows.clear();
    const fragment = document.createDocumentFragment();
    for (const sentence of this.sentences) {
      const row = this.createRow(sentence);
      if (sentence.id === this.activeId) row.el.classList.add('active');
      fragment.append(row.el);
      this.rows.set(sentence.id, row);
    }
    this.listEl.append(fragment);
    this.refreshEmpty();
  }

  private createRow(sentence: Sentence): Row {
    const el = document.createElement('div');
    el.className = 'item';
    el.dataset.id = String(sentence.id);
    const time = document.createElement('div');
    time.className = 'time';
    time.textContent = formatTime(sentence.start);
    const body = document.createElement('div');
    body.className = 'body';
    const src = document.createElement('div');
    src.className = 'src';
    src.textContent = sentence.text;
    const tgt = document.createElement('div');
    tgt.className = 'tgt';
    tgt.textContent = this.rendered.get(sentence.id) ?? '';
    body.append(src, tgt);
    el.append(time, body);
    return { sentence, el, tgtEl: tgt };
  }

  private refreshEmpty(): void {
    if (!this.emptyEl || !this.listEl) return;
    const isEmpty = this.sentences.length === 0;
    this.emptyEl.textContent = this.emptyText;
    this.emptyEl.classList.toggle('hidden', !isEmpty);
    this.listEl.style.display = isEmpty ? 'none' : 'block';
  }

  setEmptyHint(text: string): void {
    this.emptyText = text;
    this.refreshEmpty();
  }

  setTranslation(id: number, text: string): void {
    const row = this.rows.get(id);
    if (!row) return;
    const clean = text.trim();
    if ((this.rendered.get(id) ?? '') === clean) return;
    if (clean) {
      this.rendered.set(id, clean);
      row.tgtEl.textContent = clean;
    } else {
      this.rendered.delete(id);
      row.tgtEl.textContent = '';
    }
  }

  syncTranslations(map: ReadonlyMap<number, string>): void {
    for (const [id, text] of map) this.setTranslation(id, text);
    for (const id of [...this.rendered.keys()]) {
      if (!map.has(id)) this.setTranslation(id, '');
    }
  }

  clearTranslations(): void {
    for (const id of [...this.rendered.keys()]) this.setTranslation(id, '');
    this.rendered.clear();
  }

  setProgress(translated: number, total: number, canTranslateAll: boolean): void {
    if (this.progressEl) {
      this.progressEl.textContent = total > 0 ? `已译 ${translated}/${total}` : '';
    }
    const button = this.translateBtn;
    if (!button) return;
    if (!canTranslateAll) {
      button.style.display = 'none';
      return;
    }
    button.style.display = '';
    const done = total > 0 && translated >= total;
    button.disabled = total === 0 || done;
    button.textContent = done ? '已全部翻译' : '翻译全文';
  }

  setActiveSentence(id: number | null): void {
    if (this.activeId === id) return;
    if (this.activeId !== null) {
      this.rows.get(this.activeId)?.el.classList.remove('active');
    }
    this.activeId = id;
    if (id !== null) {
      this.rows.get(id)?.el.classList.add('active');
    }
    if (this.follow) this.scrollToActive();
  }

  private updateFollowButton(): void {
    if (!this.followBtn) return;
    this.followBtn.textContent = this.follow ? '跟随中' : '回到当前';
    this.followBtn.classList.toggle('paused', !this.follow);
  }

  private handleFollowClick(): void {
    if (!this.follow) {
      this.follow = true;
      this.updateFollowButton();
    }
    this.scrollToActive();
  }

  private scrollToActive(): void {
    if (!this.visible || !this.listEl || this.activeId === null) return;
    const row = this.rows.get(this.activeId);
    if (!row) return;
    const top = row.el.offsetTop - this.listEl.clientHeight / 2 + row.el.offsetHeight / 2;
    this.suppressScrollUntil = performance.now() + 700;
    this.listEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  private getSelectionText(): string {
    const shadow = this.shadow as ShadowRootWithSelection | null;
    const selection = shadow?.getSelection?.() ?? window.getSelection();
    return selection?.toString().trim() ?? '';
  }

  private onListClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const item = target.closest('.item');
    if (!item) return;
    const id = Number(item.getAttribute('data-id'));
    if (!Number.isFinite(id)) return;
    const row = this.rows.get(id);
    if (!row) return;
    if (this.getSelectionText() !== '') return;
    this.handlers.onSeek(row.sentence.start);
  };

  private onListScroll = (): void => {
    if (!this.visible) return;
    if (performance.now() < this.suppressScrollUntil) return;
    if (!this.follow) return;
    this.follow = false;
    this.updateFollowButton();
  };

  destroy(): void {
    this.host?.remove();
    this.host = null;
    this.shadow = null;
    this.player = null;
    this.panelEl = null;
    this.listEl = null;
    this.progressEl = null;
    this.followBtn = null;
    this.translateBtn = null;
    this.emptyEl = null;
    this.rows.clear();
    this.rendered.clear();
    this.sentences = [];
    this.activeId = null;
  }
}
