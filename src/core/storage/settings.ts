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

/** Merge unknown storage content over defaults, clamping every numeric field. */
export function mergeSettings(raw: unknown): ExtensionSettings {
  const r = asObj(raw);
  const apiRaw = asObj(r.api);
  const asrRaw = asObj(r.asr);
  const displayRaw = asObj(r.display);
  const contextRaw = asObj(r.context);
  const batchRaw = asObj(r.batch);

  const api: ApiConfig = {
    baseUrl: str(apiRaw.baseUrl, DEFAULT_SETTINGS.api.baseUrl).trim(),
    apiKey: str(apiRaw.apiKey, DEFAULT_SETTINGS.api.apiKey).trim(),
    model: str(apiRaw.model, DEFAULT_SETTINGS.api.model).trim(),
  };

  const asr: AsrSettings = {
    reuseTranslationApi: bool(
      asrRaw.reuseTranslationApi,
      DEFAULT_SETTINGS.asr.reuseTranslationApi,
    ),
    baseUrl: str(asrRaw.baseUrl, DEFAULT_SETTINGS.asr.baseUrl).trim(),
    apiKey: str(asrRaw.apiKey, DEFAULT_SETTINGS.asr.apiKey).trim(),
    model: str(asrRaw.model, DEFAULT_SETTINGS.asr.model).trim(),
    language: str(asrRaw.language, DEFAULT_SETTINGS.asr.language).trim(),
  };

  const display: DisplaySettings = {
    mode: displayRaw.mode === 'translated' ? 'translated' : 'bilingual',
    fontSize: Math.round(num(displayRaw.fontSize, DEFAULT_SETTINGS.display.fontSize, 14, 64)),
    bottomPercent: Math.round(
      num(displayRaw.bottomPercent, DEFAULT_SETTINGS.display.bottomPercent, 0, 60),
    ),
    textOpacity: num(displayRaw.textOpacity, DEFAULT_SETTINGS.display.textOpacity, 0.3, 1),
    backgroundOpacity: num(
      displayRaw.backgroundOpacity,
      DEFAULT_SETTINGS.display.backgroundOpacity,
      0,
      0.95,
    ),
    hideNativeCaptions: bool(
      displayRaw.hideNativeCaptions,
      DEFAULT_SETTINGS.display.hideNativeCaptions,
    ),
  };

  const context: ContextSettings = {
    enabled: bool(contextRaw.enabled, DEFAULT_SETTINGS.context.enabled),
    useVideoMeta: bool(contextRaw.useVideoMeta, DEFAULT_SETTINGS.context.useVideoMeta),
    glossaryText: str(contextRaw.glossaryText, DEFAULT_SETTINGS.context.glossaryText),
    prefetchAheadBatches: Math.round(
      num(
        contextRaw.prefetchAheadBatches,
        DEFAULT_SETTINGS.context.prefetchAheadBatches,
        0,
        5,
      ),
    ),
  };

  const batch: BatchSettings = {
    maxSentences: Math.round(num(batchRaw.maxSentences, DEFAULT_SETTINGS.batch.maxSentences, 1, 30)),
    maxChars: Math.round(num(batchRaw.maxChars, DEFAULT_SETTINGS.batch.maxChars, 200, 4000)),
  };

  const targetLang = str(r.targetLang, DEFAULT_SETTINGS.targetLang).trim();

  return {
    enabled: bool(r.enabled, DEFAULT_SETTINGS.enabled),
    targetLang: targetLang || DEFAULT_SETTINGS.targetLang,
    api,
    asr,
    display,
    context,
    batch,
  };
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
