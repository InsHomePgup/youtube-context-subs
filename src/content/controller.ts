import { buildCaptionData, findActiveSentenceIndex } from '@/core/captions/clean';
import { parseCaptionPayload } from '@/core/captions/parse';
import {
  selectPreferredTrack,
  trackKey,
  trackMatchesUrl,
} from '@/core/captions/tracks';
import {
  isApiConfigured,
  loadSettings,
  mergeSettings,
  parseGlossary,
  saveSettings,
} from '@/core/storage/settings';
import { TranslateError } from '@/core/translate/client';
import { TranslationScheduler } from '@/core/translate/scheduler';
import {
  ASR_MAX_CHUNK_DURATION_S,
  LIVE_CUE_MAX_SECONDS,
  STORAGE_KEYS,
} from '@/shared/constants';
import { toRecord } from '@/shared/guards';
import { BRIDGE_ACTIONS, BRIDGE_TYPES, MSG } from '@/shared/messages';
import type {
  CaptionCapture,
  CaptionTrackInfo,
  ContentPhase,
  ContentState,
  ContextPair,
  ExtensionSettings,
  PageKind,
  PlayerInfo,
  Sentence,
  TranslateBatchPayload,
  TranslateErrorCode,
  TranslateItem,
  VideoMeta,
} from '@/shared/types';
import { InjectBridge } from './bridge';
import { DomCaptionWatcher } from './domCaptions';
import { SubtitleOverlay } from './overlay';
import { isContentMessage, parseTranslateResponse, toPlayerInfo } from './protocol';
import { TranscriptPanel } from './transcriptPanel';

interface LiveCue {
  id: number;
  src: string;
  tgt?: string;
  showFrom: number;
  showUntil: number;
}

interface CaptureWaiter {
  track: CaptionTrackInfo;
  resolve: (capture: CaptionCapture | null) => void;
  timer: number;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  window.setTimeout(resolve, ms);
  return promise;
}


/** Page-side orchestrator: captions → translation → overlay, plus live ASR/DOM modes. */
export class ContentController {
  private settings: ExtensionSettings = mergeSettings(undefined);
  private readonly bridge = new InjectBridge();
  private readonly overlay = new SubtitleOverlay();
  private readonly panel = new TranscriptPanel({
    onSeek: (timeSec) => this.onPanelSeek(timeSec),
    onTranslateAll: () => this.prefetchAll(),
    onClose: () => this.closePanel(),
  });
  private started = false;

  private playerEl: HTMLElement | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private videoId: string | null = null;
  private initialized = false;
  private switching = false;
  private pageKind: PageKind = 'other';
  private meta: VideoMeta = {};
  private generation = 0;

  private track: CaptionTrackInfo | null = null;
  private sentences: Sentence[] = [];
  private scheduler: TranslationScheduler | null = null;
  private phase: ContentPhase = 'idle';
  private message = '';
  private errorCode: TranslateErrorCode | undefined;
  private errorTranslatedCount: number | undefined;

  private captures: CaptionCapture[] = [];
  private captureWaiters: CaptureWaiter[] = [];

  private lastRenderedKey = '';
  private lastPlayhead = -1;
  private wasAd = false;

  private liveMode: 'none' | 'dom' | 'asr' = 'none';
  private liveCue: LiveCue | null = null;
  private liveSeq = 0;
  private livePrevious: ContextPair[] = [];
  private domWatcher: DomCaptionWatcher | null = null;
  private domNoLineTimer = 0;
  private livePanelTotal = 0;
  private livePanelTranslated = 0;
  private lastSchedulerTranslated = 0;

  private asrActive = false;
  private asrChunks = 0;
  private asrError: string | undefined;

  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.settings = await loadSettings();

    this.bridge.on(BRIDGE_TYPES.timedtext, (payload) => this.onTimedtextCapture(payload));
    this.bridge.start();

    document.addEventListener('yt-navigate-finish', this.onNavigate);
    document.addEventListener('yt-page-data-updated', this.onNavigate);
    window.addEventListener('pagehide', this.onPageHide);
    chrome.storage.onChanged.addListener(this.onStorageChanged);
    chrome.runtime.onMessage.addListener(this.onRuntimeMessage);

    window.setInterval(this.tick, 500);
    window.setInterval(() => this.refreshRender(), 100);
    this.tick();
  }

  private onNavigate = (): void => {
    this.tick();
  };

  private onPageHide = (): void => {
    if (!this.asrActive) return;
    void chrome.runtime
      .sendMessage({ target: 'background', type: MSG.asrStop })
      .catch(() => {});
  };

  private onStorageChanged = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ): void => {
    if (area !== 'local') return;
    const change = changes[STORAGE_KEYS.settings];
    if (!change) return;
    const next = mergeSettings(change.newValue);
    const prev = this.settings;
    this.settings = next;
    this.applySettingsChange(prev, next);
  };

  private onRuntimeMessage = (
    message: unknown,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ): boolean | undefined => {
    if (!isContentMessage(message)) return undefined;
    switch (message.type) {
      case MSG.contentGetState:
        sendResponse(this.getState());
        return false;
      case MSG.contentRetry:
        this.retry();
        sendResponse({ ok: true });
        return false;
      case MSG.contentPrefetchAll:
        this.prefetchAll();
        sendResponse({ ok: true });
        return false;
      case MSG.contentReload:
        this.reloadFromCacheCleared();
        sendResponse({ ok: true });
        return false;
      case MSG.asrState:
        this.onAsrState(message.active === true);
        return false;
      case MSG.asrChunk:
        if (
          typeof message.text === 'string' &&
          typeof message.startWall === 'number' &&
          typeof message.endWall === 'number'
        ) {
          this.onAsrChunk(message.text, message.startWall, message.endWall);
        }
        return false;
      case MSG.asrError:
        this.onAsrError(typeof message.message === 'string' ? message.message : '语音识别出错');
        return false;
      default:
        return false;
    }
  };

  // ---------------- video / player lifecycle ----------------

  private tick = (): void => {
    this.ensurePlayer();
    const id = this.resolveVideoId();
    if ((!this.initialized || id !== this.videoId) && !this.switching) {
      this.initialized = true;
      void this.switchVideo(id);
      return;
    }
    if (!this.videoId || this.pageKind !== 'watch') return;

    const adShowing = !!this.playerEl?.classList.contains('ad-showing');
    if (adShowing !== this.wasAd) {
      this.wasAd = adShowing;
      this.overlay.setVisible(this.settings.enabled && !adShowing);
      this.updatePanelVisibility();
    }
    if (adShowing) return;

    if (this.videoEl && this.scheduler && this.settings.enabled && !this.asrActive) {
      const t = this.videoEl.currentTime;
      if (Math.abs(t - this.lastPlayhead) > 0.1) {
        this.lastPlayhead = t;
        this.scheduler.setPlayhead(t);
      }
    }
  };

  private ensurePlayer(): void {
    const player =
      document.querySelector<HTMLElement>('#movie_player') ??
      document.querySelector<HTMLElement>('.html5-video-player');
    if (!player) return;
    if (
      player !== this.playerEl ||
      !this.overlay.isAttached() ||
      !this.panel.isAttached()
    ) {
      this.playerEl = player;
      this.overlay.attach(player);
      this.panel.attach(player);
      this.overlay.applyDisplay(this.settings.display);
      this.panel.applyDisplay(this.settings.display);
      this.overlay.setVisible(this.settings.enabled && !this.wasAd);
      this.updatePanelVisibility();
      this.bindVideo(player.querySelector('video'));
    } else if (!this.videoEl || !this.videoEl.isConnected) {
      this.bindVideo(player.querySelector('video'));
    }
  }

  private bindVideo(candidate: HTMLVideoElement | null): void {
    if (!candidate || candidate === this.videoEl) return;
    this.unbindVideo();
    this.videoEl = candidate;
    candidate.addEventListener('seeked', this.onVideoSeek);
  }

  private unbindVideo(): void {
    if (!this.videoEl) return;
    this.videoEl.removeEventListener('seeked', this.onVideoSeek);
    this.videoEl = null;
  }

  private onVideoSeek = (): void => {
    if (!this.videoEl || !this.scheduler || !this.settings.enabled || this.asrActive) return;
    const t = this.videoEl.currentTime;
    this.lastPlayhead = t;
    this.scheduler.setPlayhead(t);
  };

  private resolveVideoId(): string | null {
    try {
      const u = new URL(location.href);
      if (u.pathname === '/watch') return u.searchParams.get('v');
      if (u.pathname.startsWith('/shorts/')) return u.pathname.split('/')[2] ?? null;
      return null;
    } catch {
      return null;
    }
  }

  private teardownTranslation(): void {
    this.scheduler?.stop();
    this.scheduler = null;
    this.stopDomFallback();
    if (this.liveMode !== 'asr') {
      this.liveMode = 'none';
      this.liveCue = null;
      this.livePrevious = [];
    }
  }

  private teardownVideo(): void {
    this.teardownTranslation();
    this.clearCaptureWaiters();
    this.overlay.clearCaption();
    this.overlay.setStatus('hidden', '');
    this.panel.setSentences([]);
    this.panel.clearTranslations();
    this.panel.setEmptyHint('正在读取字幕文稿…');
    this.panel.setActiveSentence(null);
    this.livePanelTotal = 0;
    this.livePanelTranslated = 0;
    this.lastSchedulerTranslated = 0;
    if (this.asrActive) {
      this.asrActive = false;
      this.liveMode = 'none';
      this.liveCue = null;
      this.livePrevious = [];
      void chrome.runtime
        .sendMessage({ target: 'background', type: MSG.asrStop })
        .catch(() => {});
    }
    this.asrChunks = 0;
    this.asrError = undefined;
    this.unbindVideo();
    this.pageKind = 'other';
  }

  private async switchVideo(id: string | null): Promise<void> {
    if (this.switching) return;
    this.switching = true;
    const gen = ++this.generation;
    try {
      this.teardownVideo();
      this.videoId = id;
      this.captures = [];
      this.sentences = [];
      this.track = null;
      this.meta = {};
      this.errorCode = undefined;
      this.errorTranslatedCount = undefined;
      this.phase = 'idle';
      this.message = '';
      this.lastRenderedKey = '';
      this.lastPlayhead = -1;

      if (!id) {
        this.phase = 'unsupported';
        this.message = '请打开 YouTube 视频观看页';
        this.overlay.setVisible(false);
        this.overlay.setStatus('hidden', '');
        this.panel.setEmptyHint(this.message);
        this.updatePanelVisibility();
        return;
      }

      this.phase = 'loading';
      this.message = '正在读取视频信息…';
      this.overlay.setStatus('info', this.message);
      this.panel.setEmptyHint('正在读取视频信息…');

      const info = await this.getPlayerInfo(gen);
      if (gen !== this.generation) return;
      if (!info) {
        this.fail('无法读取 YouTube 播放器信息，请刷新页面后重试');
        return;
      }

      this.pageKind = info.pageKind;
      this.meta = { title: info.title, channel: info.channel, description: info.description };
      this.updatePanelVisibility();
      if (info.pageKind !== 'watch') {
        this.phase = 'unsupported';
        this.message =
          info.pageKind === 'shorts'
            ? 'Shorts 暂不支持，请在普通视频观看页使用'
            : info.pageKind === 'live'
              ? '直播暂不支持，请观看回放或普通视频'
              : '请打开 YouTube 视频观看页';
        this.overlay.setVisible(false);
        this.overlay.setStatus('hidden', '');
        this.panel.setEmptyHint(this.message);
        this.updatePanelVisibility();
        return;
      }

      if (!this.settings.enabled) {
        this.phase = 'disabled';
        this.message = '';
        this.overlay.setVisible(false);
        this.overlay.setStatus('hidden', '');
        this.updatePanelVisibility();
        return;
      }
      await this.beginPipeline(gen, info);
    } finally {
      this.switching = false;
    }
  }

  private async getPlayerInfo(gen: number): Promise<PlayerInfo | null> {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (gen !== this.generation) return null;
      try {
        const raw = await this.bridge.command<unknown>(BRIDGE_ACTIONS.getState, undefined, 2500);
        const info = toPlayerInfo(raw);
        if (info) return info;
      } catch {
        /* inject script may not be ready yet */
      }
      await delay(250);
    }
    return null;
  }

  private fail(message: string, code: TranslateErrorCode = 'other'): void {
    this.phase = 'error';
    this.message = message;
    this.errorCode = code;
    this.overlay.setVisible(this.settings.enabled);
    this.overlay.setStatus('error', message, { label: '重试', onClick: () => this.retry() });
    this.panel.setEmptyHint(message);
    this.updatePanelVisibility();
  }

  // ---------------- caption acquisition ----------------

  private addCapture(capture: CaptionCapture): void {
    const exists = this.captures.some(
      (c) => c.url === capture.url && c.at === capture.at && c.body.length === capture.body.length,
    );
    if (exists) return;
    this.captures.unshift(capture);
    if (this.captures.length > 8) this.captures.length = 8;
  }

  private onTimedtextCapture(payload: unknown): void {
    const r = toRecord(payload);
    if (!r || typeof r.url !== 'string' || typeof r.body !== 'string') return;
    const capture: CaptionCapture = {
      url: r.url,
      body: r.body,
      at: typeof r.at === 'number' ? r.at : Date.now(),
    };
    this.addCapture(capture);
    if (this.captureWaiters.length === 0) return;

    for (const waiter of [...this.captureWaiters]) {
      if (!trackMatchesUrl(waiter.track, capture.url)) continue;
      if (!this.parseCapture(capture)) continue;
      window.clearTimeout(waiter.timer);
      this.captureWaiters = this.captureWaiters.filter((w) => w !== waiter);
      waiter.resolve(capture);
    }
  }

  private clearCaptureWaiters(): void {
    for (const waiter of this.captureWaiters) {
      window.clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    this.captureWaiters = [];
  }

  private waitForCapture(track: CaptionTrackInfo, timeoutMs: number): Promise<CaptionCapture | null> {
    const { promise, resolve } = Promise.withResolvers<CaptionCapture | null>();
    const timer = window.setTimeout(() => {
      this.captureWaiters = this.captureWaiters.filter((w) => w.timer !== timer);
      resolve(null);
    }, timeoutMs);
    this.captureWaiters.push({ track, resolve, timer });
    return promise;
  }

  private async refreshCapturesFromBridge(gen: number): Promise<void> {
    try {
      const raw = await this.bridge.command<unknown>(BRIDGE_ACTIONS.getCaptures, undefined, 2000);
      if (gen !== this.generation) return;
      const r = toRecord(raw);
      if (!r || !Array.isArray(r.captures)) return;
      for (const entry of r.captures) {
        const c = toRecord(entry);
        if (!c || typeof c.url !== 'string' || typeof c.body !== 'string') continue;
        this.addCapture({
          url: c.url,
          body: c.body,
          at: typeof c.at === 'number' ? c.at : Date.now(),
        });
      }
      this.captures.sort((a, b) => b.at - a.at);
      if (this.captures.length > 8) this.captures.length = 8;
    } catch {
      /* bridge not ready */
    }
  }

  private parseCapture(capture: CaptionCapture): Sentence[] | null {
    try {
      const cues = parseCaptionPayload(capture.body);
      if (cues.length === 0) return null;
      const data = buildCaptionData(cues);
      return data.sentences.length > 0 ? data.sentences : null;
    } catch {
      return null;
    }
  }

  private findCaptureForTrack(track: CaptionTrackInfo): CaptionCapture | null {
    for (const capture of this.captures) {
      if (!trackMatchesUrl(track, capture.url)) continue;
      if (this.parseCapture(capture)) return capture;
    }
    return null;
  }

  private findTranscript(track: CaptionTrackInfo): Sentence[] | null {
    const capture = this.findCaptureForTrack(track);
    return capture ? this.parseCapture(capture) : null;
  }

  private async fetchDirectTranscript(track: CaptionTrackInfo): Promise<Sentence[] | null> {
    if (!track.baseUrl) return null;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 5000);
    try {
      const url = new URL(track.baseUrl, location.origin);
      url.searchParams.set('fmt', 'json3');
      const response = await fetch(url.toString(), {
        credentials: 'include',
        signal: controller.signal,
      });
      if (!response.ok) return null;
      const text = await response.text();
      if (!text || text.length < 2) return null;
      const data = buildCaptionData(parseCaptionPayload(text));
      return data.sentences.length > 0 ? data.sentences : null;
    } catch {
      return null;
    } finally {
      window.clearTimeout(timer);
    }
  }

  private async activateAndWaitForCapture(
    track: CaptionTrackInfo,
    gen: number,
  ): Promise<CaptionCapture | null> {
    const waiter = this.waitForCapture(track, 4000);
    try {
      await this.bridge.command(
        BRIDGE_ACTIONS.enableCaptions,
        { languageCode: track.languageCode, kind: track.kind },
        2000,
      );
    } catch {
      /* ignore; the waiter still times out */
    }
    const captured = await waiter;
    if (gen !== this.generation) return null;
    if (captured) return captured;
    await this.refreshCapturesFromBridge(gen);
    return this.findCaptureForTrack(track);
  }

  private async beginPipeline(gen: number, initialInfo: PlayerInfo): Promise<void> {
    let info = initialInfo;
    this.phase = 'loading';
    this.message = '正在获取字幕…';
    this.errorCode = undefined;
    this.overlay.setVisible(true);
    this.overlay.setStatus('info', this.message);
    this.panel.setEmptyHint('正在获取字幕…');

    await this.refreshCapturesFromBridge(gen);
    if (gen !== this.generation) return;

    let tracks = info.tracks;
    if (tracks.length === 0) {
      await delay(1100);
      if (gen !== this.generation) return;
      const later = await this.getPlayerInfo(gen);
      if (later) {
        info = later;
        tracks = later.tracks;
        this.meta = { title: later.title, channel: later.channel, description: later.description };
      }
    }

    const track = selectPreferredTrack(tracks, {
      defaultAudioLanguage: info.defaultCaptionLanguage,
    });
    if (!track) {
      this.phase = 'no-captions';
      this.message = '该视频没有可用字幕轨道；可在扩展弹窗开启实时 AI 语音识别';
      this.track = null;
      this.sentences = [];
      this.panel.setSentences([]);
      this.panel.clearTranslations();
      this.panel.setEmptyHint('该视频没有可用字幕轨道；可在扩展弹窗开启实时 AI 语音识别');
      this.updatePanelProgress();
      this.updatePanelVisibility();
      this.overlay.setStatus('warn', '未找到字幕；可在扩展弹窗开启实时 AI 语音识别');
      return;
    }
    this.track = track;

    let sentences = this.findTranscript(track);
    if (!sentences) {
      sentences = await this.fetchDirectTranscript(track);
      if (gen !== this.generation) return;
    }
    if (!sentences) {
      const captured = await this.activateAndWaitForCapture(track, gen);
      if (gen !== this.generation) return;
      if (captured) sentences = this.parseCapture(captured);
    }
    if (gen !== this.generation) return;

    if (!sentences) {
      this.startDomFallback(
        gen,
        '字幕轨道读取失败，已切换为页面字幕实时翻译',
      );
      return;
    }

    this.sentences = sentences;
    this.panel.setSentences(sentences);
    this.livePanelTotal = 0;
    this.livePanelTranslated = 0;
    this.phase = 'ready';
    this.message = '';
    this.errorCode = undefined;
    this.createScheduler();
  }

  private startDomFallback(gen: number, reason: string): void {
    this.phase = 'live-dom';
    this.message = reason;
    this.liveMode = 'dom';
    this.liveCue = null;
    this.livePrevious = [];
    this.livePanelTotal = 0;
    this.livePanelTranslated = 0;
    if (this.sentences.length === 0) {
      this.panel.setSentences([]);
      this.panel.clearTranslations();
      this.panel.setEmptyHint('正在尝试实时翻译页面字幕…');
      this.updatePanelProgress();
    }
    this.overlay.setVisible(this.settings.enabled);
    this.overlay.setStatus('info', '正在尝试实时翻译页面字幕…');

    this.stopDomFallback();
    const watcher = new DomCaptionWatcher(
      (text) => {
        if (gen !== this.generation || this.liveMode !== 'dom') return;
        if (this.domNoLineTimer) {
          window.clearTimeout(this.domNoLineTimer);
          this.domNoLineTimer = 0;
        }
        this.phase = 'live-dom';
        this.overlay.setStatus('hidden', '');
        this.emitLiveCue(text, 4.5, `dom|${this.videoId ?? ''}`);
      },
    );
    this.domWatcher = watcher;
    watcher.start();
    this.domNoLineTimer = window.setTimeout(() => {
      this.domNoLineTimer = 0;
      if (gen !== this.generation || this.liveMode !== 'dom') return;
      this.stopDomFallback();
      this.liveMode = 'none';
      this.panel.setSentences([]);
      this.panel.clearTranslations();
      this.livePanelTotal = 0;
      this.livePanelTranslated = 0;
      this.fail(
        '无法读取该视频的字幕（YouTube 可能更新了接口）；可重试，或在扩展弹窗开启实时 AI 语音识别',
      );
    }, 6000);
  }

  private stopDomFallback(): void {
    this.domWatcher?.stop();
    this.domWatcher = null;
    if (this.domNoLineTimer) {
      window.clearTimeout(this.domNoLineTimer);
      this.domNoLineTimer = 0;
    }
  }

  // ---------------- batch translation ----------------

  private async rpcTranslate(payload: TranslateBatchPayload): Promise<TranslateItem[]> {
    const raw: unknown = await chrome.runtime.sendMessage({
      target: 'background',
      type: MSG.translateBatch,
      payload,
    });
    const response = parseTranslateResponse(raw);
    if (!response.ok) {
      throw new TranslateError(response.error, response.errorCode);
    }
    return response.items;
  }

  private createScheduler(): void {
    const track = this.track;
    if (!track || this.sentences.length === 0 || !this.settings.enabled) return;
    if (this.liveMode !== 'none' || this.asrActive) return;

    this.scheduler?.stop();
    const settings = this.settings;
    const contextEnabled = settings.context.enabled;
    const glossary = contextEnabled ? parseGlossary(settings.context.glossaryText) : {};
    const scheduler = new TranslationScheduler({
      sentences: this.sentences,
      targetLang: settings.targetLang,
      sourceLang: track.languageCode,
      video:
        contextEnabled && settings.context.useVideoMeta ? this.meta : undefined,
      glossary: Object.keys(glossary).length > 0 ? glossary : undefined,
      contextEnabled,
      prefetchAheadBatches: settings.context.prefetchAheadBatches,
      concurrency: 1,
      scope: `${this.videoId ?? ''}|${trackKey(track)}`,
      batch: settings.batch,
      translate: (payload) => this.rpcTranslate(payload),
      onUpdate: () => this.onSchedulerUpdate(),
      onError: (message, code) => this.onSchedulerError(message, code),
    });
    this.scheduler = scheduler;
    this.panel.clearTranslations();
    this.lastSchedulerTranslated = 0;
    this.errorTranslatedCount = undefined;
    this.overlay.setStatus('hidden', '');
    const t = this.videoEl?.currentTime ?? 0;
    this.lastPlayhead = t;
    scheduler.setPlayhead(t);
    scheduler.start();
    this.onSchedulerUpdate();
    this.refreshRender(true);
  }

  private onSchedulerUpdate(): void {
    const progress = this.scheduler?.getProgress();
    if (progress && this.phase === 'error') {
      if (
        this.errorTranslatedCount !== undefined &&
        progress.translated > this.errorTranslatedCount &&
        !this.errorCodeIsFatal()
      ) {
        this.phase = 'ready';
        this.errorCode = undefined;
        this.message = '';
        this.errorTranslatedCount = undefined;
        this.overlay.setStatus('hidden', '');
      }
    }
    if (this.phase === 'ready' && progress) {
      this.message = progress.total > 0 ? `已翻译 ${progress.translated}/${progress.total} 句` : '';
    }
    if (progress) {
      this.lastSchedulerTranslated = progress.translated;
      const map = this.scheduler?.getTranslatedMap();
      if (map) this.panel.syncTranslations(map);
    }
    this.updatePanelProgress();
    this.refreshRender();
  }

  private errorCodeIsFatal(): boolean {
    return (
      this.errorCode === 'auth' ||
      this.errorCode === 'quota' ||
      this.errorCode === 'missing_config' ||
      this.errorCode === 'permission' ||
      this.errorCode === 'not_found' ||
      this.errorCode === 'invalid_request'
    );
  }

  private onSchedulerError(message: string, code: TranslateErrorCode): void {
    this.phase = 'error';
    this.errorCode = code;
    this.message = message;
    this.errorTranslatedCount = this.scheduler?.getProgress().translated ?? 0;
    this.overlay.setStatus('error', message, { label: '重试', onClick: () => this.retry() });
    this.updatePanelProgress();
    this.refreshRender();
  }

  private retry(): void {
    if (this.asrActive) return;
    if (this.scheduler && this.sentences.length > 0) {
      this.phase = 'ready';
      this.errorCode = undefined;
      this.errorTranslatedCount = undefined;
      this.message = '';
      this.overlay.setStatus('hidden', '');
      this.scheduler.retryFailed();
      this.onSchedulerUpdate();
      return;
    }
    if (!this.videoId || this.pageKind !== 'watch') return;
    void this.restartPipeline();
  }

  private prefetchAll(): void {
    if (!this.scheduler || this.asrActive) return;
    this.phase = 'ready';
    this.errorCode = undefined;
    this.errorTranslatedCount = undefined;
    this.message = '';
    this.overlay.setStatus('hidden', '');
    this.scheduler.retryFailed();
    this.scheduler.prefetchAllBatches();
    this.onSchedulerUpdate();
  }

  private reloadFromCacheCleared(): void {
    if (this.asrActive) return;
    if (this.sentences.length > 0 && this.track) {
      this.phase = 'ready';
      this.errorCode = undefined;
      this.errorTranslatedCount = undefined;
      this.message = '';
      this.overlay.setStatus('hidden', '');
      this.createScheduler();
    } else if (this.videoId && this.pageKind === 'watch') {
      void this.restartPipeline();
    }
  }

  private async restartPipeline(): Promise<void> {
    if (!this.videoId || this.asrActive) return;
    const gen = ++this.generation;
    this.teardownTranslation();
    this.sentences = [];
    this.track = null;
    this.errorCode = undefined;
    this.errorTranslatedCount = undefined;
    this.lastRenderedKey = '';
    this.lastPlayhead = -1;
    this.overlay.clearCaption();
    this.panel.setSentences([]);
    this.panel.clearTranslations();
    this.panel.setEmptyHint('正在重新获取字幕…');
    this.panel.setActiveSentence(null);
    this.livePanelTotal = 0;
    this.livePanelTranslated = 0;
    this.lastSchedulerTranslated = 0;
    this.updatePanelProgress();
    if (!this.settings.enabled) {
      this.phase = 'disabled';
      this.overlay.setVisible(false);
      this.updatePanelVisibility();
      return;
    }
    this.phase = 'loading';
    this.message = '正在重新获取字幕…';
    this.overlay.setVisible(true);
    this.overlay.setStatus('info', this.message);

    const info = await this.getPlayerInfo(gen);
    if (gen !== this.generation) return;
    if (!info) {
      this.fail('无法读取 YouTube 播放器信息，请刷新页面后重试');
      return;
    }
    this.pageKind = info.pageKind;
    this.updatePanelVisibility();
    if (this.pageKind !== 'watch') {
      this.phase = 'unsupported';
      this.overlay.setVisible(false);
      this.overlay.setStatus('hidden', '');
      this.panel.setEmptyHint('请打开 YouTube 视频观看页');
      this.updatePanelVisibility();
      return;
    }
    this.meta = {
      title: info.title ?? this.meta.title,
      channel: info.channel ?? this.meta.channel,
      description: info.description ?? this.meta.description,
    };
    await this.beginPipeline(gen, info);
  }

  // ---------------- live modes (DOM fallback / ASR) ----------------

  private emitLiveCue(text: string, showSeconds: number, scope: string): void {
    if (!this.videoEl) return;
    const t = this.videoEl.currentTime;
    const id = ++this.liveSeq;
    const cue: LiveCue = { id, src: text, showFrom: t, showUntil: t + showSeconds };
    this.liveCue = cue;
    const panelLive = this.liveMode !== 'none' && this.sentences.length === 0;
    if (panelLive) {
      this.panel.appendSentence({ id, start: t, end: t + showSeconds, text });
      this.livePanelTotal += 1;
      this.updatePanelProgress();
    }

    const settings = this.settings;
    const payload: TranslateBatchPayload = {
      targetLang: settings.targetLang,
      items: [{ id, text }],
      scope,
    };
    const sourceLang = this.track?.languageCode ?? (settings.asr.language || undefined);
    if (sourceLang) payload.sourceLang = sourceLang;
    if (settings.context.enabled) {
      payload.previous = this.livePrevious.slice(-4);
      payload.next = [];
      if (settings.context.useVideoMeta) payload.video = this.meta;
      const glossary = parseGlossary(settings.context.glossaryText);
      if (Object.keys(glossary).length > 0) payload.glossary = glossary;
    }

    void this.rpcTranslate(payload)
      .then((items) => {
        const tgt = items.find((it) => it.id === id)?.text;
        this.livePrevious = [...this.livePrevious.slice(-3), tgt ? { src: text, tgt } : { src: text }];
        if (tgt && this.liveMode !== 'none' && this.sentences.length === 0) {
          this.panel.setTranslation(id, tgt);
          this.livePanelTranslated += 1;
          this.updatePanelProgress();
        }
        if (this.liveCue?.id === id && tgt) {
          this.liveCue.tgt = tgt;
          this.refreshRender(true);
        }
      })
      .catch((err: unknown) => {
        if (this.liveCue?.id !== id) return;
        const message = err instanceof Error ? err.message : String(err);
        if (this.liveMode === 'asr' || this.liveMode === 'dom') {
          this.overlay.setStatus('error', `实时翻译失败：${message}`);
        }
      });
  }

  private onAsrState(active: boolean): void {
    if (active) this.enterAsrMode();
    else this.exitAsrMode();
  }

  private enterAsrMode(): void {
    if (this.asrActive) return;
    this.teardownTranslation();
    this.asrActive = true;
    this.asrChunks = 0;
    this.asrError = undefined;
    this.liveMode = 'asr';
    this.liveCue = null;
    this.livePrevious = [];
    this.liveSeq = 0;
    this.livePanelTotal = 0;
    this.livePanelTranslated = 0;
    if (this.sentences.length === 0) {
      this.panel.setSentences([]);
      this.panel.clearTranslations();
      this.panel.setEmptyHint('实时 AI 识别中：已识别的内容会按段落追加到文稿…');
    }
    this.phase = 'asr';
    this.message = '实时 AI 语音识别中';
    this.errorCode = undefined;
    this.lastRenderedKey = '';
    this.overlay.setVisible(this.settings.enabled);
    this.overlay.clearCaption();
    this.overlay.setStatus('info', '实时 AI 识别中，等待音频分片…');
    this.updatePanelProgress();
  }

  private exitAsrMode(): void {
    if (!this.asrActive) return;
    this.asrActive = false;
    this.liveMode = 'none';
    this.liveCue = null;
    this.livePrevious = [];
    this.lastRenderedKey = '';
    this.overlay.clearCaption();
    this.overlay.setStatus('hidden', '');
    this.asrChunks = 0;

    if (!this.settings.enabled) {
      this.phase = 'disabled';
      this.updatePanelVisibility();
      return;
    }
    if (this.pageKind !== 'watch') return;
    if (this.sentences.length > 0 && this.track) {
      this.phase = 'ready';
      this.errorCode = undefined;
      this.message = '';
      this.createScheduler();
    } else if (this.track) {
      void this.restartPipeline();
    } else {
      this.phase = 'no-captions';
      this.message = '该视频没有可用字幕轨道；可在扩展弹窗开启实时 AI 语音识别';
      this.overlay.setStatus('warn', '未找到字幕；可在扩展弹窗开启实时 AI 语音识别');
      this.updatePanelProgress();
      this.updatePanelVisibility();
    }
  }

  private onAsrChunk(text: string, startWall: number, endWall: number): void {
    if (!this.asrActive || this.liveMode !== 'asr') return;
    const clean = text.trim();
    if (!clean) return;
    this.asrChunks += 1;
    this.asrError = undefined;
    const duration = Math.min(
      ASR_MAX_CHUNK_DURATION_S,
      Math.max(2, (endWall - startWall) / 1000),
    );
    const showSeconds = Math.min(LIVE_CUE_MAX_SECONDS, Math.max(6, duration + 2));
    this.overlay.setStatus('info', `实时 AI 识别中 · 已识别 ${this.asrChunks} 段（有数秒延迟）`);
    this.emitLiveCue(clean, showSeconds, `asr|${this.videoId ?? ''}`);
  }

  private onAsrError(message: string): void {
    if (!this.asrActive) return;
    this.asrError = message;
    this.overlay.setStatus('warn', `实时识别出错：${message}`);
  }

  // ---------------- settings changes ----------------

  private applySettingsChange(prev: ExtensionSettings, next: ExtensionSettings): void {
    this.overlay.applyDisplay(next.display);
    this.panel.applyDisplay(next.display);
    this.updatePanelVisibility();

    const enabledChanged = prev.enabled !== next.enabled;
    const translationChanged =
      prev.targetLang !== next.targetLang ||
      prev.api.baseUrl !== next.api.baseUrl ||
      prev.api.apiKey !== next.api.apiKey ||
      prev.api.model !== next.api.model ||
      prev.context.enabled !== next.context.enabled ||
      prev.context.useVideoMeta !== next.context.useVideoMeta ||
      prev.context.glossaryText !== next.context.glossaryText ||
      prev.context.prefetchAheadBatches !== next.context.prefetchAheadBatches ||
      prev.batch.maxSentences !== next.batch.maxSentences ||
      prev.batch.maxChars !== next.batch.maxChars;

    if (!next.enabled) {
      if (prev.enabled) {
        this.teardownTranslation();
        if (this.asrActive) {
          this.asrActive = false;
          this.liveMode = 'none';
          this.liveCue = null;
          this.livePrevious = [];
          void chrome.runtime
            .sendMessage({ target: 'background', type: MSG.asrStop })
            .catch(() => {});
        }
        this.phase = 'disabled';
        this.message = '';
        this.errorCode = undefined;
        this.errorTranslatedCount = undefined;
        this.overlay.clearCaption();
        this.overlay.setStatus('hidden', '');
        this.panel.setActiveSentence(null);
      }
      this.overlay.setVisible(false);
      this.updatePanelVisibility();
      return;
    }

    this.overlay.setVisible(!this.wasAd);

    if (enabledChanged) {
      if (this.asrActive) return;
      if (this.sentences.length > 0 && this.track && this.pageKind === 'watch') {
        this.phase = 'ready';
        this.errorCode = undefined;
        this.errorTranslatedCount = undefined;
        this.message = '';
        this.createScheduler();
      } else if (this.videoId && this.pageKind === 'watch') {
        void this.restartPipeline();
      }
      return;
    }

    if (!translationChanged) {
      this.refreshRender(true);
      return;
    }

    if (this.asrActive) return;
    if (this.sentences.length > 0 && this.track && this.pageKind === 'watch') {
      this.phase = 'ready';
      this.errorCode = undefined;
      this.errorTranslatedCount = undefined;
      this.message = '';
      this.overlay.setStatus('hidden', '');
      this.createScheduler();
    } else if (this.videoId && this.pageKind === 'watch') {
      void this.restartPipeline();
    }
  }

  // ---------------- transcript panel / helpers ----------------

  private updatePanelVisibility(): void {
    const show =
      this.settings.enabled &&
      this.settings.display.showTranscript &&
      this.pageKind === 'watch' &&
      !this.wasAd;
    this.panel.setVisible(show);
    if (show) this.updatePanelProgress();
  }

  private updatePanelProgress(): void {
    const useLivePanel =
      this.sentences.length === 0 &&
      (this.liveMode !== 'none' || this.livePanelTotal > 0);
    if (useLivePanel) {
      this.panel.setProgress(this.livePanelTranslated, this.livePanelTotal, false);
      return;
    }
    const progress = this.scheduler?.getProgress();
    const translated = progress?.translated ?? this.lastSchedulerTranslated;
    const canTranslateAll =
      this.settings.enabled &&
      this.pageKind === 'watch' &&
      !this.asrActive &&
      this.liveMode === 'none' &&
      this.sentences.length > 0;
    this.panel.setProgress(translated, this.sentences.length, canTranslateAll);
  }

  private onPanelSeek(timeSec: number): void {
    if (!this.videoEl) return;
    const duration = this.videoEl.duration;
    let target = Math.max(0, timeSec);
    if (Number.isFinite(duration) && duration > 0) target = Math.min(target, duration);
    try {
      this.videoEl.currentTime = target;
    } catch {
      return;
    }
    this.lastPlayhead = target;
    this.scheduler?.setPlayhead(target);
    this.refreshRender(true);
  }

  private closePanel(): void {
    const next: ExtensionSettings = {
      ...this.settings,
      display: { ...this.settings.display, showTranscript: false },
    };
    this.settings = next;
    this.panel.setVisible(false);
    void saveSettings(next).catch(() => {});
  }

  // ---------------- rendering / state ----------------

  private refreshRender(force = false): void {
    if (!this.settings.enabled) return;

    if (this.liveMode !== 'none') {
      const cue = this.liveCue;
      const panelLive = this.sentences.length === 0;
      if (!cue) {
        if (panelLive) this.panel.setActiveSentence(null);
        if (this.lastRenderedKey !== '') {
          this.lastRenderedKey = '';
          this.overlay.clearCaption();
        }
        return;
      }
      const t = this.videoEl?.currentTime ?? 0;
      const active = t + 0.5 >= cue.showFrom && t <= cue.showUntil + 0.4;
      if (panelLive) this.panel.setActiveSentence(active ? cue.id : null);
      if (active) {
        const key = `live|${cue.id}|${cue.tgt ?? ''}|${this.settings.display.mode}`;
        if (force || key !== this.lastRenderedKey) {
          this.lastRenderedKey = key;
          this.overlay.setCaption(cue.src, cue.tgt, this.settings.display.mode);
        }
      } else if (this.lastRenderedKey !== '') {
        this.lastRenderedKey = '';
        this.overlay.clearCaption();
      }
      return;
    }

    if (this.phase !== 'ready' && this.phase !== 'error') {
      this.panel.setActiveSentence(null);
      if (this.lastRenderedKey !== '' && this.sentences.length === 0) {
        this.lastRenderedKey = '';
        this.overlay.clearCaption();
      }
      return;
    }

    const t = this.videoEl?.currentTime ?? 0;
    const index = findActiveSentenceIndex(this.sentences, t);
    if (index < 0) {
      this.panel.setActiveSentence(null);
      if (this.lastRenderedKey !== 'none') {
        this.lastRenderedKey = 'none';
        this.overlay.clearCaption();
      }
      return;
    }

    const sentence = this.sentences[index]!;
    this.panel.setActiveSentence(sentence.id);
    const tgt = this.scheduler?.getTranslatedMap().get(sentence.id);
    const key = `s|${sentence.id}|${tgt ?? ''}|${this.settings.display.mode}`;
    if (!force && key === this.lastRenderedKey) return;
    this.lastRenderedKey = key;
    this.overlay.setCaption(sentence.text, tgt, this.settings.display.mode);
  }

  getState(): ContentState {
    const progress = this.scheduler?.getProgress();
    const state: ContentState = {
      ok: true,
      href: location.href,
      pageKind: this.pageKind,
      videoId: this.videoId ?? undefined,
      enabled: this.settings.enabled,
      phase: this.phase,
      message: this.message,
      errorCode: this.errorCode,
      sentences: this.sentences.length,
      translated: progress?.translated ?? this.lastSchedulerTranslated,
      asrActive: this.asrActive,
      asrChunks: this.asrChunks,
      asrError: this.asrError,
      apiConfigured: isApiConfigured(this.settings.api),
      liveMode: this.liveMode,
    };
    if (this.track) {
      state.track = {
        key: trackKey(this.track),
        name: this.track.name,
        languageCode: this.track.languageCode,
        kind: this.track.kind,
      };
    }
    return state;
  }
}
