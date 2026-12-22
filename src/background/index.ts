import { TranslationCache } from '@/core/storage/cache';
import {
  isBaseUrlAndModelSet,
  loadSettings,
  resolveAsrConfig,
} from '@/core/storage/settings';
import { testConnection, translateBatch, TranslateError } from '@/core/translate/client';
import {
  apiOriginPattern,
  describeEndpoint,
  normalizeChatCompletionsUrl,
} from '@/core/translate/url';
import {
  ASR_CHUNK_MS,
  OFFSCREEN_DOCUMENT_PATH,
  PROMPT_VERSION,
  STORAGE_KEYS,
  TEST_CONNECTION_TIMEOUT_MS,
} from '@/shared/constants';
import { toRecord } from '@/shared/guards';
import { MSG } from '@/shared/messages';
import type {
  AsrSessionInfo,
  ContextPair,
  TranslateBatchPayload,
  TranslateErrorCode,
  TranslateFailure,
  TranslateItem,
  TranslateResponse,
  VideoMeta,
} from '@/shared/types';

const cache = new TranslationCache();

interface AsrRuntimeSession {
  tabId: number;
  sessionId: string;
  startedAt: number;
  chunks: number;
  lastError?: string;
}

let asrSession: AsrRuntimeSession | null = null;
let asrLoaded = false;
let creatingOffscreen: Promise<void> | null = null;

function failure(code: TranslateErrorCode, error: string): TranslateFailure {
  return { ok: false, errorCode: code, error };
}

function errorToFailure(err: unknown): TranslateFailure {
  if (err instanceof TranslateError) return failure(err.code, err.message);
  if (err instanceof Error) return failure('other', err.message);
  return failure('other', '未知错误');
}

async function hasHostPermission(baseUrl: string): Promise<boolean> {
  const pattern = apiOriginPattern(baseUrl);
  if (!pattern) return false;
  try {
    return await chrome.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}

function fnv1a(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
  );
}

function sanitizePayload(raw: unknown, fallbackTargetLang: string): TranslateBatchPayload | null {
  const r = toRecord(raw);
  if (!r) return null;
  if (!Array.isArray(r.items)) return null;

  const items: TranslateItem[] = [];
  for (const entry of r.items) {
    const item = toRecord(entry);
    if (!item) continue;
    const id = typeof item.id === 'number' ? item.id : Number(item.id);
    const text = typeof item.text === 'string' ? item.text.trim() : '';
    if (!Number.isFinite(id) || !text) continue;
    items.push({ id, text });
  }
  if (items.length === 0) return null;

  const payload: TranslateBatchPayload = {
    targetLang:
      typeof r.targetLang === 'string' && r.targetLang.trim()
        ? r.targetLang.trim()
        : fallbackTargetLang,
    items,
  };
  if (typeof r.scope === 'string' && r.scope.trim()) payload.scope = r.scope.trim();
  if (typeof r.sourceLang === 'string' && r.sourceLang.trim()) {
    payload.sourceLang = r.sourceLang.trim();
  }

  const videoRaw = toRecord(r.video);
  if (videoRaw) {
    const video: VideoMeta = {};
    if (typeof videoRaw.title === 'string') video.title = videoRaw.title;
    if (typeof videoRaw.channel === 'string') video.channel = videoRaw.channel;
    if (typeof videoRaw.description === 'string') video.description = videoRaw.description;
    if (video.title || video.channel || video.description) payload.video = video;
  }

  const glossaryRaw = toRecord(r.glossary);
  if (glossaryRaw) {
    const glossary: Record<string, string> = {};
    for (const [k, v] of Object.entries(glossaryRaw)) {
      if (typeof v === 'string' && k.trim() && v.trim()) glossary[k] = v;
    }
    if (Object.keys(glossary).length > 0) payload.glossary = glossary;
  }

  if (Array.isArray(r.previous)) {
    const previous: ContextPair[] = [];
    for (const entry of r.previous.slice(-8)) {
      const pair = toRecord(entry);
      if (!pair || typeof pair.src !== 'string') continue;
      const item: ContextPair = { src: pair.src };
      if (typeof pair.tgt === 'string' && pair.tgt) item.tgt = pair.tgt;
      previous.push(item);
    }
    if (previous.length > 0) payload.previous = previous;
  }

  if (Array.isArray(r.next)) {
    const next = r.next.filter((line): line is string => typeof line === 'string').slice(0, 8);
    if (next.length > 0) payload.next = next;
  }

  return payload;
}

function buildCacheKey(payload: TranslateBatchPayload, model: string, endpointLabel: string): string {
  const core = {
    v: PROMPT_VERSION,
    model,
    endpoint: endpointLabel,
    targetLang: payload.targetLang,
    sourceLang: payload.sourceLang ?? '',
    video: payload.video ?? null,
    glossary: payload.glossary ?? null,
    // Source-only context keeps cache hits stable even if look-ahead or
    // previous translations were unavailable on an earlier visit.
    previous: payload.previous?.map((p) => p.src) ?? [],
    next: payload.next ?? [],
    items: payload.items,
  };
  return `${payload.scope ?? 'global'}|${fnv1a(JSON.stringify(core))}`;
}

async function handleTranslate(raw: unknown): Promise<TranslateResponse> {
  const settings = await loadSettings();
  const config = settings.api;
  if (!isBaseUrlAndModelSet(config)) {
    return failure('missing_config', 'API 未配置：请在扩展设置页填写 Base URL 与模型名称');
  }
  if (!(await hasHostPermission(config.baseUrl))) {
    return failure(
      'permission',
      `尚未授权访问 API 域名（${apiOriginPattern(config.baseUrl) ?? config.baseUrl}）。请打开扩展设置页，点击“保存”并在浏览器弹窗中允许访问。`,
    );
  }

  const payload = sanitizePayload(raw, settings.targetLang);
  if (!payload) return failure('invalid_request', '没有可翻译的内容');

  const endpointLabel = describeEndpoint(normalizeChatCompletionsUrl(config.baseUrl));
  const key = buildCacheKey(payload, config.model, endpointLabel);
  const scope = payload.scope ?? 'global';

  const cached = await cache.get(key);
  if (cached) return { ok: true, items: cached, cached: true };

  try {
    const result = await translateBatch(config, payload);
    await cache.set(key, result.items, scope);
    return { ok: true, items: result.items, cached: false };
  } catch (err) {
    return errorToFailure(err);
  }
}

async function handleTestApi(raw: unknown): Promise<unknown> {
  const r = toRecord(raw);
  const apiRaw = toRecord(r?.api);
  if (!apiRaw) return failure('invalid_request', '缺少 API 配置');
  const config = {
    baseUrl: typeof apiRaw.baseUrl === 'string' ? apiRaw.baseUrl.trim() : '',
    apiKey: typeof apiRaw.apiKey === 'string' ? apiRaw.apiKey.trim() : '',
    model: typeof apiRaw.model === 'string' ? apiRaw.model.trim() : '',
  };
  if (!isBaseUrlAndModelSet(config)) {
    return failure('missing_config', '请先填写 Base URL 与模型名称');
  }
  if (!(await hasHostPermission(config.baseUrl))) {
    return failure(
      'permission',
      `尚未授权访问 API 域名（${apiOriginPattern(config.baseUrl) ?? config.baseUrl}）。请先点击“保存”并在浏览器弹窗中允许访问，再测试连接。`,
    );
  }
  try {
    const reply = await testConnection(config, { timeoutMs: TEST_CONNECTION_TIMEOUT_MS });
    return { ok: true, reply };
  } catch (err) {
    return errorToFailure(err);
  }
}

async function handleClearCache(raw: unknown): Promise<unknown> {
  const r = toRecord(raw);
  const prefix = typeof r?.scopePrefix === 'string' && r.scopePrefix ? r.scopePrefix : undefined;
  const removed = await cache.clear(prefix);
  return { ok: true, removed };
}

// ---------------- ASR (tab audio + offscreen document) ----------------

function isAsrSession(value: unknown): value is AsrRuntimeSession {
  const r = toRecord(value);
  return (
    !!r &&
    typeof r.tabId === 'number' &&
    typeof r.sessionId === 'string' &&
    typeof r.startedAt === 'number' &&
    typeof r.chunks === 'number'
  );
}

async function ensureAsrLoaded(): Promise<void> {
  if (asrLoaded) return;
  asrLoaded = true;
  try {
    const stored = await chrome.storage.session.get(STORAGE_KEYS.asrSession);
    const raw = stored[STORAGE_KEYS.asrSession];
    if (isAsrSession(raw)) asrSession = raw;
  } catch {
    /* storage.session may be unavailable on very old Chrome */
  }
}

async function persistAsr(): Promise<void> {
  try {
    if (asrSession) {
      await chrome.storage.session.set({ [STORAGE_KEYS.asrSession]: asrSession });
    } else {
      await chrome.storage.session.remove(STORAGE_KEYS.asrSession);
    }
  } catch {
    /* non-fatal */
  }
}

async function hasOffscreenDocument(): Promise<boolean> {
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    });
    return contexts.length > 0;
  } catch {
    return false;
  }
}

async function ensureOffscreen(): Promise<void> {
  if (await hasOffscreenDocument()) return;
  if (!creatingOffscreen) {
    creatingOffscreen = chrome.offscreen
      .createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: [
          chrome.offscreen.Reason.USER_MEDIA,
          chrome.offscreen.Reason.AUDIO_PLAYBACK,
        ],
        justification:
          'Capture tab audio for live subtitle transcription and route it back so the user can hear the video',
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        if (!/single offscreen/i.test(message)) throw err;
      })
      .finally(() => {
        creatingOffscreen = null;
      });
  }
  await creatingOffscreen;
}

async function closeOffscreen(): Promise<void> {
  try {
    if (await hasOffscreenDocument()) await chrome.offscreen.closeDocument();
  } catch {
    /* ignore */
  }
}

async function sendToOffscreen(message: Record<string, unknown>): Promise<unknown> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      return await chrome.runtime.sendMessage({ target: 'offscreen', ...message });
    } catch (err) {
      lastError = err;
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 100);
      await promise;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('offscreen document unreachable');
}

async function notifyContent(tabId: number, payload: Record<string, unknown>): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { target: 'content', ...payload });
  } catch {
    /* content script not present (e.g. tab navigating) */
  }
}

async function stopAsrInternal(tabId: number): Promise<void> {
  await ensureAsrLoaded();
  const current = asrSession;
  if (!current || current.tabId !== tabId) {
    if (!current) await closeOffscreen();
    return;
  }
  asrSession = null;
  await persistAsr();
  try {
    await sendToOffscreen({ type: MSG.asrOffscreenStop, tabId });
  } catch {
    /* offscreen may already be gone */
  }
  await closeOffscreen();
  await notifyContent(tabId, { type: MSG.asrState, active: false });
}

function offscreenErrorMessage(response: unknown, fallback: string): string {
  const r = toRecord(response);
  return r && typeof r.error === 'string' && r.error ? r.error : fallback;
}

async function handleAsrStart(raw: unknown): Promise<Record<string, unknown>> {
  const r = toRecord(raw);
  const tabId = typeof r?.tabId === 'number' ? r.tabId : -1;
  const streamId = typeof r?.streamId === 'string' ? r.streamId : '';
  if (tabId < 0 || !streamId) return { ok: false, error: '缺少标签页或音频流信息' };

  const settings = await loadSettings();
  const config = resolveAsrConfig(settings);
  if (!isBaseUrlAndModelSet(config)) {
    return {
      ok: false,
      error: '语音识别 API 未配置：请在设置页填写 ASR Base URL / 模型（默认复用翻译 API）',
    };
  }
  if (!(await hasHostPermission(config.baseUrl))) {
    return {
      ok: false,
      error: `尚未授权访问语音识别 API 域名（${apiOriginPattern(config.baseUrl) ?? config.baseUrl}），请到设置页保存并授权`,
    };
  }

  await ensureAsrLoaded();
  if (asrSession) await stopAsrInternal(asrSession.tabId);

  try {
    await ensureOffscreen();
  } catch (err) {
    return {
      ok: false,
      error: `无法创建后台音频处理文档：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const sessionId = `asr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  let response: unknown;
  try {
    response = await sendToOffscreen({
      type: MSG.asrOffscreenStart,
      streamId,
      tabId,
      sessionId,
      config,
      protocol: settings.asr.protocol,
      language: settings.asr.language,
      chunkMs: ASR_CHUNK_MS,
    });
  } catch (err) {
    await closeOffscreen();
    return {
      ok: false,
      error: `无法启动音频录制：${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const respRecord = toRecord(response);
  if (!respRecord || respRecord.ok !== true) {
    await closeOffscreen();
    return { ok: false, error: offscreenErrorMessage(response, '无法启动音频录制') };
  }

  asrSession = { tabId, sessionId, startedAt: Date.now(), chunks: 0 };
  await persistAsr();
  await notifyContent(tabId, { type: MSG.asrState, active: true });
  return { ok: true };
}

async function handleAsrStop(raw: unknown): Promise<Record<string, unknown>> {
  const r = toRecord(raw);
  const tabId = typeof r?.tabId === 'number' ? r.tabId : -1;
  if (tabId < 0) return { ok: false, error: '缺少标签页信息' };
  await stopAsrInternal(tabId);
  return { ok: true };
}

async function handleAsrStatus(raw: unknown): Promise<AsrSessionInfo> {
  const r = toRecord(raw);
  const tabId = typeof r?.tabId === 'number' ? r.tabId : -1;
  await ensureAsrLoaded();
  if (asrSession && !(await hasOffscreenDocument())) {
    asrSession = null;
    await persistAsr();
  }
  if (asrSession && asrSession.tabId === tabId) {
    return {
      active: true,
      tabId: asrSession.tabId,
      startedAt: asrSession.startedAt,
      chunks: asrSession.chunks,
      lastError: asrSession.lastError,
    };
  }
  return { active: false, chunks: 0 };
}

async function handleOffscreenChunk(raw: unknown): Promise<Record<string, unknown>> {
  const r = toRecord(raw);
  if (!r) return { ok: false };
  const tabId = typeof r.tabId === 'number' ? r.tabId : -1;
  const sessionId = typeof r.sessionId === 'string' ? r.sessionId : '';
  const text = typeof r.text === 'string' ? r.text.trim() : '';
  const index = typeof r.index === 'number' ? r.index : -1;
  const startWall = typeof r.startWall === 'number' ? r.startWall : 0;
  const endWall = typeof r.endWall === 'number' ? r.endWall : 0;
  if (!text || tabId < 0 || index < 0) return { ok: true };

  await ensureAsrLoaded();
  if (!asrSession || asrSession.tabId !== tabId || asrSession.sessionId !== sessionId) {
    return { ok: true };
  }
  asrSession.chunks = Math.max(asrSession.chunks, index + 1);
  asrSession.lastError = undefined;
  await persistAsr();
  await notifyContent(tabId, {
    type: MSG.asrChunk,
    index,
    text,
    startWall,
    endWall,
  });
  return { ok: true };
}

async function handleOffscreenError(raw: unknown): Promise<Record<string, unknown>> {
  const r = toRecord(raw);
  if (!r) return { ok: false };
  const tabId = typeof r.tabId === 'number' ? r.tabId : -1;
  const sessionId = typeof r.sessionId === 'string' ? r.sessionId : '';
  const message = typeof r.message === 'string' ? r.message : '语音识别出错';
  await ensureAsrLoaded();
  if (!asrSession || asrSession.tabId !== tabId || asrSession.sessionId !== sessionId) {
    return { ok: true };
  }
  asrSession.lastError = message;
  await persistAsr();
  await notifyContent(tabId, { type: MSG.asrError, message });
  return { ok: true };
}

async function handleOffscreenStopped(raw: unknown): Promise<Record<string, unknown>> {
  const r = toRecord(raw);
  if (!r) return { ok: false };
  const tabId = typeof r.tabId === 'number' ? r.tabId : -1;
  const sessionId = typeof r.sessionId === 'string' ? r.sessionId : '';
  const error = typeof r.error === 'string' ? r.error : undefined;
  await ensureAsrLoaded();
  if (!asrSession || asrSession.tabId !== tabId || asrSession.sessionId !== sessionId) {
    return { ok: true };
  }
  asrSession = null;
  await persistAsr();
  await closeOffscreen();
  await notifyContent(tabId, { type: MSG.asrState, active: false, error });
  return { ok: true };
}

async function routeBackgroundMessage(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  const type = typeof message.type === 'string' ? message.type : '';
  switch (type) {
    case MSG.translateBatch:
      return handleTranslate(message.payload);
    case MSG.testApi:
      return handleTestApi(message);
    case MSG.clearCache:
      return handleClearCache(message);
    case MSG.asrStart:
      return handleAsrStart(message);
    case MSG.asrStop: {
      if (typeof message.tabId !== 'number' && typeof sender.tab?.id === 'number') {
        return handleAsrStop({ tabId: sender.tab.id });
      }
      return handleAsrStop(message);
    }
    case MSG.asrStatus:
      return handleAsrStatus(message);
    case MSG.asrChunk:
      return handleOffscreenChunk(message);
    case MSG.asrError:
      return handleOffscreenError(message);
    case MSG.asrOffscreenStopped:
      return handleOffscreenStopped(message);
    default:
      return { ok: false, error: 'unknown_message_type' };
  }
}

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  const r = toRecord(message);
  if (!r || r.target !== 'background') return undefined;
  const task = routeBackgroundMessage(r, sender).catch((err: unknown) => errorToFailure(err));
  task.then((response) => {
    try {
      sendResponse(response);
    } catch {
      /* channel closed */
    }
  });
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    await ensureAsrLoaded();
    if (asrSession?.tabId === tabId) await stopAsrInternal(tabId);
  })();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== 'loading') return;
  void (async () => {
    await ensureAsrLoaded();
    if (asrSession?.tabId === tabId) await stopAsrInternal(tabId);
  })();
});
