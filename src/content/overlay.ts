import { DEFAULT_SETTINGS } from '@/shared/constants';
import type { DisplayMode, DisplaySettings } from '@/shared/types';

export type StatusLevel = 'hidden' | 'info' | 'warn' | 'error';

export interface StatusAction {
  label: string;
  onClick: () => void;
}

const HOST_ID = 'ytcs-overlay-root';
const STATUS_ID = 'ytcs-status-root';
const STYLE_ID = 'ytcs-native-caption-style';

const CAPTION_CSS = `
:host { all: initial; }
.box {
  display: none;
  flex-direction: column;
  align-items: center;
  max-width: 100%;
  box-sizing: border-box;
  padding: 0.3em 0.65em;
  border-radius: 8px;
  text-align: center;
  color: rgba(255, 255, 255, var(--ytcs-text-opacity, 0.95));
  background: rgba(0, 0, 0, var(--ytcs-bg-opacity, 0.55));
  font-family: "YouTube Noto", Roboto, "Helvetica Neue", Arial, "PingFang SC",
    "Microsoft YaHei", sans-serif;
  font-size: var(--ytcs-font-size, 28px);
  line-height: 1.36;
  font-weight: 500;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.85);
  overflow-wrap: anywhere;
}
.source {
  display: none;
  width: 100%;
  font-size: 0.76em;
  font-weight: 400;
  opacity: 0.92;
  margin-bottom: 0.12em;
}
.translated { width: 100%; }
.translated.pending { opacity: 0.72; font-weight: 400; font-style: italic; }
`;

const STATUS_CSS = `
:host { all: initial; }
.pill {
  display: none;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: 999px;
  background: rgba(20, 20, 24, 0.82);
  color: #f5f5f5;
  font-family: Roboto, Arial, "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 12px;
  line-height: 1.3;
  max-width: 460px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  backdrop-filter: blur(4px);
}
.pill.info { border: 1px solid rgba(255, 255, 255, 0.16); }
.pill.warn { border: 1px solid rgba(255, 196, 0, 0.55); }
.pill.error { border: 1px solid rgba(255, 99, 99, 0.65); }
.pill button {
  all: unset;
  cursor: pointer;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.18);
  color: #fff;
  font-size: 12px;
  white-space: nowrap;
}
.pill button:hover { background: rgba(255, 255, 255, 0.3); }
`;

/** Shadow-DOM subtitle layer mounted over the YouTube player. */
export class SubtitleOverlay {
  private player: HTMLElement | null = null;
  private host: HTMLDivElement | null = null;
  private statusHost: HTMLDivElement | null = null;
  private boxEl: HTMLDivElement | null = null;
  private sourceEl: HTMLDivElement | null = null;
  private translatedEl: HTMLDivElement | null = null;
  private pillEl: HTMLDivElement | null = null;
  private statusTextEl: HTMLSpanElement | null = null;
  private actionBtn: HTMLButtonElement | null = null;
  private display: DisplaySettings = DEFAULT_SETTINGS.display;
  private visible = true;
  private statusLevel: StatusLevel = 'hidden';
  private statusAction: StatusAction | null = null;
  private hasCaption = false;

  attach(player: HTMLElement): void {
    if (this.player === player && this.host?.isConnected && this.statusHost?.isConnected) {
      return;
    }
    this.removeHosts();
    this.player = player;

    const host = document.createElement('div');
    host.id = HOST_ID;
    host.style.cssText =
      'position:absolute;left:0;right:0;bottom:12%;display:none;justify-content:center;' +
      'padding:0 4%;box-sizing:border-box;pointer-events:none;z-index:65;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CAPTION_CSS;
    const box = document.createElement('div');
    box.className = 'box';
    const source = document.createElement('div');
    source.className = 'source';
    const translated = document.createElement('div');
    translated.className = 'translated';
    box.append(source, translated);
    shadow.append(style, box);
    player.appendChild(host);

    const statusHost = document.createElement('div');
    statusHost.id = STATUS_ID;
    statusHost.style.cssText =
      'position:absolute;top:12px;left:12px;z-index:66;pointer-events:none;display:none;';
    const statusShadow = statusHost.attachShadow({ mode: 'open' });
    const statusStyle = document.createElement('style');
    statusStyle.textContent = STATUS_CSS;
    const pill = document.createElement('div');
    pill.className = 'pill';
    const text = document.createElement('span');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.style.display = 'none';
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      event.preventDefault();
      this.statusAction?.onClick();
    });
    pill.append(text, btn);
    statusShadow.append(statusStyle, pill);
    player.appendChild(statusHost);

    this.host = host;
    this.statusHost = statusHost;
    this.boxEl = box;
    this.sourceEl = source;
    this.translatedEl = translated;
    this.pillEl = pill;
    this.statusTextEl = text;
    this.actionBtn = btn;

    this.ensureNativeStyle();
    this.applyDisplay(this.display);
    this.refreshVisibility();
  }

  isAttached(): boolean {
    return !!this.host?.isConnected && !!this.player?.isConnected;
  }

  private ensureNativeStyle(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent =
      '.ytcs-hide-native .ytp-caption-window-container { display: none !important; }';
    document.head.appendChild(style);
  }

  private removeHosts(): void {
    if (this.player) this.player.classList.remove('ytcs-hide-native');
    this.host?.remove();
    this.statusHost?.remove();
    this.host = null;
    this.statusHost = null;
    this.boxEl = null;
    this.sourceEl = null;
    this.translatedEl = null;
    this.pillEl = null;
    this.statusTextEl = null;
    this.actionBtn = null;
  }

  applyDisplay(display: DisplaySettings): void {
    this.display = display;
    const host = this.host;
    if (!host) return;
    host.style.bottom = `${display.bottomPercent}%`;
    host.style.setProperty('--ytcs-font-size', `${display.fontSize}px`);
    host.style.setProperty('--ytcs-text-opacity', String(display.textOpacity));
    host.style.setProperty('--ytcs-bg-opacity', String(display.backgroundOpacity));
    this.syncNativeCaptions();
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    this.refreshVisibility();
    if (!visible) this.syncNativeCaptions();
  }

  private refreshVisibility(): void {
    if (this.host) {
      this.host.style.display = this.visible && this.hasCaption ? 'flex' : 'none';
    }
    if (this.statusHost) {
      const show = this.visible && this.statusLevel !== 'hidden';
      this.statusHost.style.display = show ? 'block' : 'none';
      if (this.pillEl) {
        this.pillEl.style.display = show ? 'flex' : 'none';
        this.pillEl.className = `pill ${this.statusLevel === 'hidden' ? 'info' : this.statusLevel}`;
      }
    }
  }

  private syncNativeCaptions(): void {
    if (!this.player) return;
    const hide =
      this.visible &&
      this.hasCaption &&
      this.display.hideNativeCaptions;
    this.player.classList.toggle('ytcs-hide-native', hide);
  }

  clearCaption(): void {
    this.hasCaption = false;
    if (this.boxEl) this.boxEl.style.display = 'none';
    if (this.sourceEl) this.sourceEl.textContent = '';
    if (this.translatedEl) {
      this.translatedEl.textContent = '';
      this.translatedEl.classList.remove('pending');
    }
    this.refreshVisibility();
    this.syncNativeCaptions();
  }

  setCaption(src: string, tgt: string | undefined, mode: DisplayMode): void {
    if (!this.boxEl || !this.sourceEl || !this.translatedEl) return;
    const source = src.trim();
    const translation = (tgt ?? '').trim();
    if (!source && !translation) {
      this.clearCaption();
      return;
    }
    this.hasCaption = true;
    const showSourceLine = mode === 'bilingual' && translation !== '';
    this.sourceEl.textContent = source;
    this.sourceEl.style.display = showSourceLine ? 'block' : 'none';
    this.translatedEl.textContent = translation || source;
    this.translatedEl.classList.toggle('pending', translation === '');
    this.boxEl.style.display = 'flex';
    this.refreshVisibility();
    this.syncNativeCaptions();
  }

  setStatus(level: StatusLevel, text: string, action?: StatusAction): void {
    this.statusLevel = level;
    this.statusAction = action ?? null;
    if (this.statusTextEl) this.statusTextEl.textContent = text;
    if (this.actionBtn) {
      if (action) {
        this.actionBtn.textContent = action.label;
        this.actionBtn.style.display = '';
      } else {
        this.actionBtn.style.display = 'none';
      }
    }
    if (this.statusHost) this.statusHost.style.pointerEvents = 'none';
    if (this.pillEl) this.pillEl.style.pointerEvents = action ? 'auto' : 'none';
    this.refreshVisibility();
  }

  destroy(): void {
    this.removeHosts();
    this.player = null;
    this.statusLevel = 'hidden';
    this.hasCaption = false;
    document.getElementById(STYLE_ID)?.remove();
  }
}
