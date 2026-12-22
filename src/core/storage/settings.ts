import { DEFAULT_SETTINGS, STORAGE_KEYS } from '@/shared/constants';
import { apiOriginPattern } from '@/core/translate/url';
import type {
  ApiConfig,
  AsrSettings,
  BatchSettings,
  ContextSettings,
  DisplaySettings,
  ExtensionSettings,
} from '@/shared/types';

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value : fallback;
}

function num(value: unknown, fallback: number, min: number, max: number): number {
  const n =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function mergeWithFallback(raw: unknown, fallback: ExtensionSettings): ExtensionSettings {
  const r = asObj(raw);
  const apiRaw = asObj(r.api);
  const asrRaw = asObj(r.asr);
  const displayRaw = asObj(r.display);
  const contextRaw = asObj(r.context);
  const batchRaw = asObj(r.batch);

  const api: ApiConfig = {
    baseUrl: str(apiRaw.baseUrl, fallback.api.baseUrl).trim(),
    apiKey: str(apiRaw.apiKey, fallback.api.apiKey).trim(),
    model: str(apiRaw.model, fallback.api.model).trim(),
  };

  const asr: AsrSettings = {
    reuseTranslationApi: bool(asrRaw.reuseTranslationApi, fallback.asr.reuseTranslationApi),
    protocol:
      asrRaw.protocol === 'dashscope-chat' || asrRaw.protocol === 'openai-transcriptions'
        ? asrRaw.protocol
        : fallback.asr.protocol,
    baseUrl: str(asrRaw.baseUrl, fallback.asr.baseUrl).trim(),
    apiKey: str(asrRaw.apiKey, fallback.asr.apiKey).trim(),
    model: str(asrRaw.model, fallback.asr.model).trim(),
    language: str(asrRaw.language, fallback.asr.language).trim(),
  };

  const display: DisplaySettings = {
    mode:
      displayRaw.mode === 'translated' || displayRaw.mode === 'bilingual'
        ? displayRaw.mode
        : fallback.display.mode,
    showTranscript: bool(displayRaw.showTranscript, fallback.display.showTranscript),
    fontSize: Math.round(num(displayRaw.fontSize, fallback.display.fontSize, 14, 64)),
    bottomPercent: Math.round(
      num(displayRaw.bottomPercent, fallback.display.bottomPercent, 0, 60),
    ),
    textOpacity: num(displayRaw.textOpacity, fallback.display.textOpacity, 0.3, 1),
    backgroundOpacity: num(
      displayRaw.backgroundOpacity,
      fallback.display.backgroundOpacity,
      0,
      0.95,
    ),
    hideNativeCaptions: bool(displayRaw.hideNativeCaptions, fallback.display.hideNativeCaptions),
  };

  const context: ContextSettings = {
    enabled: bool(contextRaw.enabled, fallback.context.enabled),
    useVideoMeta: bool(contextRaw.useVideoMeta, fallback.context.useVideoMeta),
    glossaryText: str(contextRaw.glossaryText, fallback.context.glossaryText),
    prefetchAheadBatches: Math.round(
      num(
        contextRaw.prefetchAheadBatches,
        fallback.context.prefetchAheadBatches,
        0,
        5,
      ),
    ),
  };

  const batch: BatchSettings = {
    maxSentences: Math.round(
      num(batchRaw.maxSentences, fallback.batch.maxSentences, 1, 30),
    ),
    maxChars: Math.round(num(batchRaw.maxChars, fallback.batch.maxChars, 200, 4000)),
  };

  const targetLang = str(r.targetLang, fallback.targetLang).trim();

  return {
    enabled: bool(r.enabled, fallback.enabled),
    targetLang: targetLang || fallback.targetLang,
    api,
    asr,
    display,
    context,
    batch,
  };
}

/** Merge unknown storage content over defaults, clamping every numeric field. */
export function mergeSettings(raw: unknown): ExtensionSettings {
  return mergeWithFallback(raw, DEFAULT_SETTINGS);
}

/**
 * Merge a partial config (e.g. an imported JSON file) over current settings.
 * Missing sections/fields keep their current values; invalid values fall back too.
 */
export function mergePartialSettings(
  current: ExtensionSettings,
  patch: unknown,
): ExtensionSettings {
  return mergeWithFallback(patch, current);
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.settings);
  return mergeSettings(stored[STORAGE_KEYS.settings]);
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.settings]: mergeSettings(settings),
  });
}

/** Parse "source=translation" lines into a glossary map. */
export function parseGlossary(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  let count = 0;
  for (const line of text.split(/\r?\n/)) {
    if (count >= 100) break;
    const m = line.match(/^\s*(.+?)\s*[=＝]\s*(.+?)\s*$/);
    if (!m) continue;
    const key = m[1]!.trim();
    const value = m[2]!.trim();
    if (!key || !value) continue;
    out[key.slice(0, 200)] = value.slice(0, 200);
    count += 1;
  }
  return out;
}

export function isBaseUrlAndModelSet(config: ApiConfig): boolean {
  return config.baseUrl.trim() !== '' && config.model.trim() !== '';
}

export function isApiConfigured(api: ApiConfig): boolean {
  return isBaseUrlAndModelSet(api);
}

export function resolveAsrConfig(settings: ExtensionSettings): ApiConfig {
  if (settings.asr.reuseTranslationApi) {
    return {
      baseUrl: settings.api.baseUrl,
      apiKey: settings.api.apiKey,
      model: settings.asr.model.trim() || 'whisper-1',
    };
  }
  return {
    baseUrl: settings.asr.baseUrl,
    apiKey: settings.asr.apiKey,
    model: settings.asr.model.trim() || 'whisper-1',
  };
}

export function isAsrConfigured(settings: ExtensionSettings): boolean {
  return isBaseUrlAndModelSet(resolveAsrConfig(settings));
}

/** Host permission origins needed by the currently configured API endpoints. */
export function collectPermissionOrigins(settings: ExtensionSettings): string[] {
  const origins = new Set<string>();
  if (settings.api.baseUrl.trim() && settings.api.model.trim()) {
    const origin = apiOriginPattern(settings.api.baseUrl);
    if (origin) origins.add(origin);
  }
  if (!settings.asr.reuseTranslationApi && settings.asr.baseUrl.trim()) {
    const origin = apiOriginPattern(settings.asr.baseUrl);
    if (origin) origins.add(origin);
  }
  return [...origins];
}
