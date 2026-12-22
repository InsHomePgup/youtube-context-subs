export type PageKind = 'watch' | 'shorts' | 'live' | 'other';

export type ContentPhase =
  | 'idle'
  | 'unsupported'
  | 'disabled'
  | 'loading'
  | 'ready'
  | 'error'
  | 'no-captions'
  | 'live-dom'
  | 'asr';

export interface CaptionTrackInfo {
  baseUrl: string;
  languageCode: string;
  /** '' for human captions, 'asr' for YouTube auto-generated captions */
  kind: string;
  name: string;
  vssId?: string;
  /** true when this track is YouTube's own machine translation (tlang=) */
  isTranslated: boolean;
}

export interface PlayerInfo {
  videoId?: string;
  pageKind: PageKind;
  title?: string;
  channel?: string;
  description?: string;
  defaultCaptionLanguage?: string;
  currentTime: number;
  duration?: number;
  isAd: boolean;
  tracks: CaptionTrackInfo[];
}

export interface CaptionCapture {
  url: string;
  body: string;
  at: number;
}

export interface RawCue {
  start: number;
  end: number;
  text: string;
}

export interface Sentence {
  id: number;
  start: number;
  end: number;
  text: string;
}

export interface CaptionData {
  cues: RawCue[];
  sentences: Sentence[];
}

export interface ApiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export type AsrProtocol = 'openai-transcriptions' | 'dashscope-chat';

export interface AsrSettings {
  /** Use the same base URL / key as the translation API (model may differ). */
  reuseTranslationApi: boolean;
  protocol: AsrProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Optional BCP-47 hint for the speech recognizer; empty = auto detect. */
  language: string;
}

export type DisplayMode = 'bilingual' | 'translated';

export interface DisplaySettings {
  mode: DisplayMode;
  /** Show the article-style full transcript panel over the player. */
  showTranscript: boolean;
  /** px */
  fontSize: number;
  /** distance of the subtitle block from the bottom of the player, in % */
  bottomPercent: number;
  /** 0.3 - 1 */
  textOpacity: number;
  /** background opacity of the subtitle pill, 0 - 0.95 */
  backgroundOpacity: number;
  hideNativeCaptions: boolean;
}

export interface ContextSettings {
  enabled: boolean;
  useVideoMeta: boolean;
  /** Lines of "source=translation". */
  glossaryText: string;
  /** How many batches ahead of the playhead to prefetch. */
  prefetchAheadBatches: number;
}

export interface BatchSettings {
  maxSentences: number;
  maxChars: number;
}

export interface ExtensionSettings {
  enabled: boolean;
  /** default target language, BCP-47-ish code such as zh-CN */
  targetLang: string;
  api: ApiConfig;
  asr: AsrSettings;
  display: DisplaySettings;
  context: ContextSettings;
  batch: BatchSettings;
}

export interface TranslateItem {
  id: number;
  text: string;
}

export interface ContextPair {
  src: string;
  tgt?: string;
}

export interface VideoMeta {
  title?: string;
  channel?: string;
  description?: string;
}

export interface TranslateContext {
  targetLang: string;
  sourceLang?: string;
  video?: VideoMeta;
  glossary?: Record<string, string>;
  previous?: ContextPair[];
  next?: string[];
}

export interface TranslateBatchPayload extends TranslateContext {
  items: TranslateItem[];
  /** Cache namespace, e.g. "videoId|trackKey". */
  scope?: string;
}

export type TranslateErrorCode =
  | 'missing_config'
  | 'permission'
  | 'auth'
  | 'rate_limit'
  | 'quota'
  | 'context_length'
  | 'invalid_request'
  | 'not_found'
  | 'server'
  | 'network'
  | 'timeout'
  | 'invalid_response'
  | 'cancelled'
  | 'other';

export interface TranslateSuccess {
  ok: true;
  items: TranslateItem[];
  cached: boolean;
}

export interface TranslateFailure {
  ok: false;
  errorCode: TranslateErrorCode;
  error: string;
}

export type TranslateResponse = TranslateSuccess | TranslateFailure;

export interface AsrSessionInfo {
  active: boolean;
  tabId?: number;
  startedAt?: number;
  chunks: number;
  lastError?: string;
}

export interface ContentState {
  ok: true;
  href: string;
  pageKind: PageKind;
  videoId?: string;
  enabled: boolean;
  phase: ContentPhase;
  message: string;
  errorCode?: string;
  track?: {
    key: string;
    name: string;
    languageCode: string;
    kind: string;
  };
  sentences: number;
  translated: number;
  asrActive: boolean;
  asrChunks: number;
  asrError?: string;
  apiConfigured: boolean;
  liveMode: 'none' | 'dom' | 'asr';
}
