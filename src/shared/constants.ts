import type { ExtensionSettings, TranslateErrorCode } from './types';

export const TRANSLATE_ERROR_CODES: readonly TranslateErrorCode[] = [
  'missing_config',
  'permission',
  'auth',
  'rate_limit',
  'quota',
  'context_length',
  'invalid_request',
  'not_found',
  'server',
  'network',
  'timeout',
  'invalid_response',
  'cancelled',
  'other',
];

export const EXTENSION_NAME = 'yt-context-subs';
export const PROMPT_VERSION = '2026-12-1';

export const YOUTUBE_URL_PATTERNS = [
  'https://www.youtube.com/*',
  'https://youtube.com/*',
  'https://m.youtube.com/*',
];

export const STORAGE_KEYS = {
  settings: 'ytcs:settings',
  cache: 'ytcs:cache',
  asrSession: 'ytcs:asrSession',
} as const;

export const BRIDGE_SOURCE = 'ytcs';

export const DEFAULT_SETTINGS: ExtensionSettings = {
  enabled: true,
  targetLang: 'zh-CN',
  api: {
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
  },
  asr: {
    reuseTranslationApi: true,
    protocol: 'openai-transcriptions',
    baseUrl: '',
    apiKey: '',
    model: 'whisper-1',
    language: '',
  },
  display: {
    mode: 'bilingual',
    showTranscript: false,
    fontSize: 28,
    bottomPercent: 12,
    textOpacity: 0.95,
    backgroundOpacity: 0.55,
    hideNativeCaptions: true,
  },
  context: {
    enabled: true,
    useVideoMeta: true,
    glossaryText: '',
    prefetchAheadBatches: 2,
  },
  batch: {
    maxSentences: 10,
    maxChars: 1200,
  },
};

export const TRANSLATE_TIMEOUT_MS = 60_000;
export const TEST_CONNECTION_TIMEOUT_MS = 25_000;
export const TRANSCRIBE_TIMEOUT_MS = 90_000;

export const CONTEXT_LIMITS = {
  /** Previous translated sentences included in a prompt. */
  maxPreviousPairs: 4,
  /** Next untranslated sentences included as look-ahead. */
  maxLookahead: 3,
  /** Characters of the video description kept in the prompt. */
  descChars: 320,
  /** Characters of a single glossary line / total glossary. */
  glossaryChars: 2000,
} as const;

export const CACHE_MAX_ENTRIES = 400;

export const ASR_CHUNK_MS = 10_000;
export const ASR_SILENCE_PEAK = 0.004;
export const ASR_MAX_CHUNK_DURATION_S = 14;

/** Playhead gap tolerance when picking the active sentence (seconds). */
export const SENTENCE_GAP_TOLERANCE = 0.35;

export const LIVE_CUE_MAX_SECONDS = 12;
export const LIVE_CUE_CONCURRENCY = 2;

export const OFFSCREEN_DOCUMENT_PATH = 'src/offscreen/index.html';
