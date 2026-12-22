import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { STORAGE_KEYS } from '@/shared/constants';
import { toRecord } from '@/shared/guards';
import { MSG } from '@/shared/messages';
import { TARGET_LANGUAGES, targetLanguageLabel } from '@/shared/lang';
import {
  isApiConfigured,
  isAsrConfigured,
  loadSettings,
  mergeSettings,
  saveSettings,
} from '@/core/storage/settings';
import type {
  AsrSessionInfo,
  ContentPhase,
  ContentState,
  ExtensionSettings,
} from '@/shared/types';

const PHASE_TEXT: Record<ContentPhase, string> = {
  idle: '准备中…',
  unsupported: '请打开 YouTube 视频观看页',
  disabled: '字幕翻译已关闭',
  loading: '加载中…',
  ready: '翻译就绪',
  error: '出错了',
  'no-captions': '没有可用字幕',
  'live-dom': '页面字幕实时翻译中',
  asr: '实时 AI 语音识别中',
};

function parseContentState(raw: unknown): ContentState | null {
  const r = toRecord(raw);
  if (!r || r.ok !== true || typeof r.phase !== 'string') return null;
  const trackRaw = toRecord(r.track);
  const state: ContentState = {
    ok: true,
    href: typeof r.href === 'string' ? r.href : '',
    pageKind:
      r.pageKind === 'watch' || r.pageKind === 'shorts' || r.pageKind === 'live'
        ? r.pageKind
        : 'other',
    videoId: typeof r.videoId === 'string' ? r.videoId : undefined,
    enabled: r.enabled === true,
    phase: r.phase as ContentPhase,
    message: typeof r.message === 'string' ? r.message : '',
    errorCode: typeof r.errorCode === 'string' ? r.errorCode : undefined,
    sentences: typeof r.sentences === 'number' ? r.sentences : 0,
    translated: typeof r.translated === 'number' ? r.translated : 0,
    asrActive: r.asrActive === true,
    asrChunks: typeof r.asrChunks === 'number' ? r.asrChunks : 0,
    asrError: typeof r.asrError === 'string' ? r.asrError : undefined,
    apiConfigured: r.apiConfigured === true,
    liveMode: r.liveMode === 'dom' || r.liveMode === 'asr' ? r.liveMode : 'none',
  };
  if (
    trackRaw &&
    typeof trackRaw.key === 'string' &&
    typeof trackRaw.name === 'string' &&
    typeof trackRaw.languageCode === 'string' &&
    typeof trackRaw.kind === 'string'
  ) {
    state.track = {
      key: trackRaw.key,
      name: trackRaw.name,
      languageCode: trackRaw.languageCode,
      kind: trackRaw.kind,
    };
  }
  return state;
}

function parseAsrInfo(raw: unknown): AsrSessionInfo {
  const r = toRecord(raw);
  if (!r || r.active !== true) return { active: false, chunks: 0 };
  return {
    active: true,
    tabId: typeof r.tabId === 'number' ? r.tabId : undefined,
    startedAt: typeof r.startedAt === 'number' ? r.startedAt : undefined,
    chunks: typeof r.chunks === 'number' ? r.chunks : 0,
    lastError: typeof r.lastError === 'string' ? r.lastError : undefined,
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function Logo(): ReactElement {
  return (
    <div className="logo" aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none">
        <rect x="3" y="6" width="18" height="4" rx="2" fill="#fff" />
        <rect x="6" y="14" width="12" height="3.4" rx="1.7" fill="#fff" opacity="0.82" />
      </svg>
    </div>
  );
}

export function PopupApp(): ReactElement {
  const [settings, setSettings] = useState<ExtensionSettings | null>(null);
  const [tab, setTab] = useState<chrome.tabs.Tab | null>(null);
  const [state, setState] = useState<ContentState | null>(null);
  const [contentError, setContentError] = useState<string | null>(null);
  const [asr, setAsr] = useState<AsrSessionInfo>({ active: false, chunks: 0 });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef<number>(0);

  const flash = useCallback((message: string) => {
    setNotice(message);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 5000);
  }, []);

  const refresh = useCallback(async () => {
    if (!tab?.id) return;
    try {
      const raw: unknown = await chrome.tabs.sendMessage(tab.id, {
        target: 'content',
        type: MSG.contentGetState,
      });
      const parsed = parseContentState(raw);
      setState(parsed);
      setContentError(parsed ? null : '无法读取页面状态，请刷新 YouTube 页面后重试');
    } catch {
      setState(null);
      setContentError('无法连接到当前页面；如果是刚安装扩展，请刷新 YouTube 页面');
    }
    try {
      const raw: unknown = await chrome.runtime.sendMessage({
        target: 'background',
        type: MSG.asrStatus,
        tabId: tab.id,
      });
      setAsr(parseAsrInfo(raw));
    } catch {
      /* ignore background status errors */
    }
  }, [tab?.id]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [loaded, tabs] = await Promise.all([
          loadSettings(),
          chrome.tabs.query({ active: true, currentWindow: true }),
        ]);
        if (cancelled) return;
        setSettings(loaded);
        setTab(tabs[0] ?? null);
      } catch (err) {
        if (!cancelled) setContentError(errorMessage(err));
      }
    })();

    const onStorage = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ): void => {
      if (area !== 'local') return;
      const change = changes[STORAGE_KEYS.settings];
      if (!change) return;
      setSettings(mergeSettings(change.newValue));
    };
    chrome.storage.onChanged.addListener(onStorage);
    return () => {
      cancelled = true;
      chrome.storage.onChanged.removeListener(onStorage);
      window.clearTimeout(noticeTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!tab?.id) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 700);
    return () => window.clearInterval(timer);
  }, [tab?.id, refresh]);

  const updateSettings = useCallback((mutator: (prev: ExtensionSettings) => ExtensionSettings) => {
    setSettings((prev) => {
      if (!prev) return prev;
      const next = mergeSettings(mutator(prev));
      void saveSettings(next).catch((err: unknown) => {
        flash(`保存设置失败：${errorMessage(err)}`);
      });
      return next;
    });
  }, [flash]);

  const isYouTube =
    !!tab?.url && /^https:\/\/(www\.|m\.)?youtube\.com\/watch\?/.test(tab.url);
  const asrActive = asr.active || state?.asrActive === true;
  const asrChunks = Math.max(asr.chunks, state?.asrChunks ?? 0);
  const apiReady = settings ? isApiConfigured(settings.api) : false;
  const asrReady = settings ? isAsrConfigured(settings) : false;
  const phase = state?.phase ?? 'idle';

  const handleToggleEnabled = (): void => {
    if (!settings) return;
    updateSettings((prev) => ({ ...prev, enabled: !prev.enabled }));
  };

  const handleRetry = async (): Promise<void> => {
    if (!tab?.id) return;
    setBusy('retry');
    try {
      await chrome.tabs.sendMessage(tab.id, { target: 'content', type: MSG.contentRetry });
      await refresh();
    } catch (err) {
      flash(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handlePrefetchAll = async (): Promise<void> => {
    if (!tab?.id) return;
    setBusy('prefetch');
    try {
      await chrome.tabs.sendMessage(tab.id, {
        target: 'content',
        type: MSG.contentPrefetchAll,
      });
      flash('已开始后台预翻译全片');
      await refresh();
    } catch (err) {
      flash(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleClearCache = async (): Promise<void> => {
    if (!tab?.id) return;
    setBusy('cache');
    try {
      const scopePrefix = state?.videoId ? `${state.videoId}|` : undefined;
      const resp: unknown = await chrome.runtime.sendMessage({
        target: 'background',
        type: MSG.clearCache,
        ...(scopePrefix ? { scopePrefix } : {}),
      });
      const r = toRecord(resp);
      const removed = r && typeof r.removed === 'number' ? r.removed : 0;
      if (state?.videoId) {
        await chrome.tabs.sendMessage(tab.id, {
          target: 'content',
          type: MSG.contentReload,
        });
      }
      flash(`已清除 ${removed} 条缓存`);
      await refresh();
    } catch (err) {
      flash(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const handleStartAsr = async (): Promise<void> => {
    if (!tab?.id || !settings) return;
    if (!asrReady) {
      flash('请先在设置页配置 ASR 模型（默认复用翻译 API）');
      return;
    }
    setBusy('asr-start');
    try {
      // Must run directly from the click gesture.
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      const resp: unknown = await chrome.runtime.sendMessage({
        target: 'background',
        type: MSG.asrStart,
        tabId: tab.id,
        streamId,
      });
      const r = toRecord(resp);
      if (!r || r.ok !== true) {
        flash(r && typeof r.error === 'string' ? r.error : '无法启动实时识别');
      } else {
        flash('实时 AI 字幕已开启（约 10 秒分段，有数秒延迟）');
      }
      await refresh();
    } catch (err) {
      flash(`无法捕获标签页音频：${errorMessage(err)}。请刷新页面后重试`);
    } finally {
      setBusy(null);
    }
  };

  const handleStopAsr = async (): Promise<void> => {
    if (!tab?.id) return;
    setBusy('asr-stop');
    try {
      await chrome.runtime.sendMessage({
        target: 'background',
        type: MSG.asrStop,
        tabId: tab.id,
      });
      await refresh();
    } catch (err) {
      flash(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const openOptions = (): void => {
    void chrome.runtime.openOptionsPage();
  };

  if (!settings) {
    return (
      <div className="popup">
        <div className="header">
          <Logo />
          <div className="title-wrap">
            <div className="title">YouTube 上下文翻译字幕</div>
            <div className="subtitle">正在加载…</div>
          </div>
        </div>
      </div>
    );
  }

  const display = settings.display;
  const phaseLine = (() => {
    if (contentError) return contentError;
    if (!state) return PHASE_TEXT.idle;
    if (state.phase === 'ready' && state.track) {
      const kind = state.track.kind === 'asr' ? '自动生成' : '人工';
      const progress =
        state.sentences > 0
          ? ` · 已翻译 ${state.translated}/${state.sentences} 句`
          : '';
      return `字幕：${state.track.name}（${kind}）${progress}`;
    }
    if (state.phase === 'asr') {
      return `${PHASE_TEXT.asr} · 已识别 ${asrChunks} 段`;
    }
    return state.message || PHASE_TEXT[state.phase] || '';
  })();

  const dotClass = (() => {
    if (contentError) return 'error';
    if (!state) return 'warn';
    if (state.phase === 'error') return 'error';
    if (state.phase === 'no-captions' || state.phase === 'unsupported') return 'warn';
    if (state.phase === 'loading' || state.phase === 'idle') return 'spin';
    return 'ok';
  })();

  return (
    <div className="popup">
      <div className="header">
        <Logo />
        <div className="title-wrap">
          <div className="title">YouTube 上下文翻译字幕</div>
          <div className="subtitle">
            {targetLanguageLabel(settings.targetLang)} · 自定义 API
          </div>
        </div>
        <button
          type="button"
          className="switch"
          role="switch"
          aria-checked={settings.enabled}
          aria-label="启用字幕翻译"
          onClick={handleToggleEnabled}
        >
          <span className="knob" />
        </button>
      </div>

      {!isYouTube && (
        <div className="banner warn">请打开 YouTube 视频观看页后再使用本扩展。</div>
      )}

      {isYouTube && (
        <div className="card soft">
          <div className="status-line">
            <span className={`dot ${dotClass}`} />
            <span style={{ flex: 1 }}>{phaseLine}</span>
          </div>
          {state?.phase === 'error' && (
            <div className="actions">
              <button
                type="button"
                className="btn small"
                disabled={busy !== null}
                onClick={() => void handleRetry()}
              >
                重试
              </button>
            </div>
          )}
          {state && state.phase === 'ready' && state.sentences > 0 && (
            <div className="actions">
              <button
                type="button"
                className="btn small"
                disabled={busy !== null}
                onClick={() => void handlePrefetchAll()}
              >
                后台预翻译全片
              </button>
              <button
                type="button"
                className="btn small"
                disabled={busy !== null}
                onClick={() => void handleClearCache()}
              >
                清除本视频缓存
              </button>
            </div>
          )}
        </div>
      )}

      {!apiReady && (
        <div className="banner warn" style={{ flexDirection: 'column', gap: 6 }}>
          <span>尚未配置翻译 API（Base URL / 模型）。</span>
          <button type="button" className="btn small" onClick={openOptions}>
            打开设置
          </button>
        </div>
      )}

      <div className="card">
        <div className="row">
          <span className="label">目标语言</span>
          <select
            aria-label="目标语言"
            style={{ width: 150 }}
            value={settings.targetLang}
            onChange={(event) =>
              updateSettings((prev) => ({ ...prev, targetLang: event.target.value }))
            }
          >
            {TARGET_LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
        </div>
        <div className="row">
          <span className="label">显示方式</span>
          <div className="segmented" role="group" aria-label="显示方式">
            <button
              type="button"
              className={display.mode === 'bilingual' ? 'active' : ''}
              onClick={() =>
                updateSettings((prev) => ({
                  ...prev,
                  display: { ...prev.display, mode: 'bilingual' },
                }))
              }
            >
              双语
            </button>
            <button
              type="button"
              className={display.mode === 'translated' ? 'active' : ''}
              onClick={() =>
                updateSettings((prev) => ({
                  ...prev,
                  display: { ...prev.display, mode: 'translated' },
                }))
              }
            >
              仅译文
            </button>
          </div>
        </div>
        <div className="slider-row">
          <span className="muted">字号</span>
          <input
            type="range"
            min={16}
            max={56}
            step={1}
            value={display.fontSize}
            aria-label="字幕字号"
            onChange={(event) =>
              updateSettings((prev) => ({
                ...prev,
                display: { ...prev.display, fontSize: Number(event.target.value) },
              }))
            }
          />
          <span className="value">{display.fontSize}px</span>
        </div>
        <div className="slider-row">
          <span className="muted">底部距离</span>
          <input
            type="range"
            min={2}
            max={45}
            step={1}
            value={display.bottomPercent}
            aria-label="字幕底部距离"
            onChange={(event) =>
              updateSettings((prev) => ({
                ...prev,
                display: { ...prev.display, bottomPercent: Number(event.target.value) },
              }))
            }
          />
          <span className="value">{display.bottomPercent}%</span>
        </div>
        <div className="row">
          <span className="label">文章视图</span>
          <label className="check">
            <input
              type="checkbox"
              checked={display.showTranscript}
              onChange={(event) =>
                updateSettings((prev) => ({
                  ...prev,
                  display: { ...prev.display, showTranscript: event.target.checked },
                }))
              }
            />
            <span>显示完整字幕文稿</span>
          </label>
        </div>
      </div>

      {isYouTube && (
        <div className="card">
          <details open={phase === 'no-captions' || asrActive}>
            <summary>没有字幕？实时 AI 语音识别（捕获标签页音频）</summary>
            <div className="details-body">
              <div className="hint">
                每隔约 10 秒把音频分片发到你配置的 Whisper 兼容接口识别，再结合上下文翻译。
                有明显延迟（数秒到十几秒），会消耗 API 用量；适用于没有字幕轨道的视频。
              </div>
              <div className="asr-actions">
                {asrActive ? (
                  <button
                    type="button"
                    className="btn danger"
                    disabled={busy !== null}
                    onClick={() => void handleStopAsr()}
                  >
                    {busy === 'asr-stop' ? '正在停止…' : '停止实时识别'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy !== null || !settings.enabled}
                    onClick={() => void handleStartAsr()}
                  >
                    {busy === 'asr-start' ? '正在开启…' : '开启实时 AI 字幕'}
                  </button>
                )}
              </div>
              {asrActive && (
                <div className="hint">
                  已识别 {asrChunks} 段 · 模型 {settings.asr.model || 'whisper-1'}
                </div>
              )}
              {!asrReady && (
                <div className="banner warn">
                  语音识别 API 未配置（模型与 Base URL）。可在设置中复用翻译 API。
                </div>
              )}
              {(asr.lastError || state?.asrError) && (
                <div className="banner error">{asr.lastError || state?.asrError}</div>
              )}
            </div>
          </details>
        </div>
      )}

      {notice && <div className="banner info notice">{notice}</div>}

      <div className="footer">
        <button type="button" className="btn link" onClick={openOptions}>
          设置（API Key / 上下文 / 术语表）
        </button>
        <span className="footer-meta">v{chrome.runtime.getManifest().version}</span>
      </div>
    </div>
  );
}
