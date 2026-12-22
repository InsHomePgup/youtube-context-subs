import { TRANSCRIBE_TIMEOUT_MS, TRANSLATE_TIMEOUT_MS } from '@/shared/constants';
import type {
  AsrProtocol,
  TranslateBatchPayload,
  TranslateErrorCode,
  TranslateItem,
} from '@/shared/types';
import {
  buildMessages,
  parseTranslationArray,
  PromptParseError,
  type ChatMessage,
} from './prompt';
import {
  describeEndpoint,
  isValidHttpUrl,
  normalizeChatCompletionsUrl,
  normalizeTranscriptionsUrl,
} from './url';

export class TranslateError extends Error {
  readonly code: TranslateErrorCode;

  constructor(message: string, code: TranslateErrorCode) {
    super(message);
    this.name = 'TranslateError';
    this.code = code;
  }
}

export interface ApiConfigLike {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface RequestOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const CONTEXT_LENGTH_RE =
  /context[ _-]?length|context_length|maximum context|too many tokens|token limit|reduce the length|prompt is too long|exceeds? (the )?(max(imum)? )?context|max_tokens/i;

function redact(text: string, apiKey: string): string {
  let out = text;
  if (apiKey && apiKey.length >= 4) {
    out = out.split(apiKey).join('***');
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, 240);
}

function providerMessage(bodyText: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('<')) return '';
  try {
    const json = JSON.parse(trimmed) as {
      error?: { message?: string } | string;
      message?: string;
    };
    const err = json.error;
    if (typeof err === 'string') return err;
    if (err && typeof err.message === 'string') return err.message;
    if (typeof json.message === 'string') return json.message;
  } catch {
    /* not JSON */
  }
  return trimmed;
}

export function classifyHttpError(
  status: number,
  bodyText: string,
  endpointLabel: string,
  apiKey = '',
): TranslateError {
  const detail = redact(providerMessage(bodyText), apiKey);
  const suffix = detail ? `：${detail}` : '';

  if (status === 401 || status === 403) {
    return new TranslateError(
      `鉴权失败（HTTP ${status}，${endpointLabel}），请检查 API Key${suffix}`,
      'auth',
    );
  }
  if (status === 402) {
    return new TranslateError(`额度不足或需要付费（HTTP 402）${suffix}`, 'quota');
  }
  if (status === 429) {
    return new TranslateError(`请求过于频繁（HTTP 429）${suffix}`, 'rate_limit');
  }
  if (status === 404) {
    return new TranslateError(
      `接口地址或模型不存在（HTTP 404，${endpointLabel}）${suffix}`,
      'not_found',
    );
  }
  if (CONTEXT_LENGTH_RE.test(detail) || CONTEXT_LENGTH_RE.test(bodyText)) {
    return new TranslateError(`输入超过模型上下文长度${suffix}`, 'context_length');
  }
  if (status === 400 || status === 422) {
    return new TranslateError(`请求被拒绝（HTTP ${status}）${suffix}`, 'invalid_request');
  }
  if (status >= 500) {
    return new TranslateError(`服务端错误（HTTP ${status}）${suffix}`, 'server');
  }
  return new TranslateError(`请求失败（HTTP ${status}）${suffix}`, 'other');
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new TranslateError(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`, 'timeout');
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new TranslateError(`网络请求失败：${message.slice(0, 160)}`, 'network');
  } finally {
    clearTimeout(timer);
  }
}

function authHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const key = apiKey.trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

function assertConfig(config: ApiConfigLike): void {
  if (!config.baseUrl.trim() || !config.model.trim()) {
    throw new TranslateError('API 未配置完整：请填写 Base URL 与模型名称', 'missing_config');
  }
  if (!isValidHttpUrl(config.baseUrl)) {
    throw new TranslateError(
      `API Base URL 无效：${config.baseUrl.slice(0, 80)}`,
      'missing_config',
    );
  }
}

function extractContent(data: unknown): string {
  if (!data || typeof data !== 'object' || !('choices' in data)) return '';
  if (!Array.isArray(data.choices)) return '';
  const choice: unknown = data.choices[0];
  if (!choice || typeof choice !== 'object') return '';
  let content: unknown;
  if ('message' in choice && choice.message && typeof choice.message === 'object') {
    if ('content' in choice.message) content = choice.message.content;
  } else if ('text' in choice) {
    content = choice.text;
  }
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part: unknown) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') {
          return part.text;
        }
        return '';
      })
      .join('');
  }
  return '';
}

export interface ChatOptions extends RequestOptions {
  temperature?: number;
}

/** Call an OpenAI-compatible /chat/completions endpoint and return message content. */
export async function chatComplete(
  config: ApiConfigLike,
  messages: ChatMessage[],
  opts: ChatOptions = {},
): Promise<string> {
  assertConfig(config);
  const endpoint = normalizeChatCompletionsUrl(config.baseUrl);
  const label = describeEndpoint(endpoint);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? TRANSLATE_TIMEOUT_MS;

  const response = await fetchWithTimeout(
    fetchImpl,
    endpoint,
    {
      method: 'POST',
      headers: authHeaders(config.apiKey),
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: opts.temperature ?? 0.2,
        stream: false,
      }),
    },
    timeoutMs,
  );

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw classifyHttpError(response.status, body, label, config.apiKey);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new TranslateError('API 返回的不是有效 JSON', 'invalid_response');
  }
  const content = extractContent(data).trim();
  if (!content) {
    throw new TranslateError('API 返回内容为空', 'invalid_response');
  }
  return content;
}

export interface TranslateBatchResult {
  items: TranslateItem[];
}

/**
 * Translate one batch. If the model omits ids, ask once more for only the
 * missing items before failing.
 */
export async function translateBatch(
  config: ApiConfigLike,
  payload: TranslateBatchPayload,
  opts: RequestOptions = {},
): Promise<TranslateBatchResult> {
  if (payload.items.length === 0) return { items: [] };

  const expectedIds = payload.items.map((it) => it.id);
  const first = await chatComplete(config, buildMessages(payload), opts);

  let parsed;
  try {
    parsed = parseTranslationArray(first, expectedIds);
  } catch (err) {
    if (err instanceof PromptParseError) {
      throw new TranslateError(`模型返回格式无法解析：${err.message}`, 'invalid_response');
    }
    throw err;
  }

  if (parsed.missing.length === 0) {
    return { items: parsed.items };
  }

  const missingSet = new Set(parsed.missing);
  const missingItems = payload.items.filter((it) => missingSet.has(it.id));
  const second = await chatComplete(
    config,
    buildMessages({ ...payload, items: missingItems }),
    opts,
  );
  let parsedMissing;
  try {
    parsedMissing = parseTranslationArray(second, parsed.missing);
  } catch (err) {
    if (err instanceof PromptParseError) {
      throw new TranslateError(
        `模型返回缺少 ${parsed.missing.length} 条翻译，补译失败：${err.message}`,
        'invalid_response',
      );
    }
    throw err;
  }
  if (parsedMissing.missing.length > 0) {
    throw new TranslateError(
      `模型返回缺少 ${parsedMissing.missing.length} 条翻译（id: ${parsedMissing.missing.slice(0, 8).join(', ')}）`,
      'invalid_response',
    );
  }

  const byId = new Map<number, string>();
  for (const it of [...parsed.items, ...parsedMissing.items]) byId.set(it.id, it.text);
  return {
    items: expectedIds
      .map((id) => ({ id, text: byId.get(id) ?? '' }))
      .filter((it) => it.text !== ''),
  };
}

export interface TranscribeOptions extends RequestOptions {
  protocol?: AsrProtocol;
  language?: string;
  prompt?: string;
  filename?: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, i + step);
    let part = '';
    for (let j = 0; j < slice.length; j++) part += String.fromCharCode(slice[j]!);
    binary += part;
  }
  return btoa(binary);
}

async function blobToDataUri(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const mime = (blob.type || 'audio/webm').split(';')[0]!.trim() || 'audio/webm';
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

async function transcribeOpenAiAudio(
  config: ApiConfigLike,
  audio: Blob,
  opts: TranscribeOptions,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<string> {
  const endpoint = normalizeTranscriptionsUrl(config.baseUrl);
  const label = describeEndpoint(endpoint);

  const form = new FormData();
  form.append('file', audio, opts.filename ?? 'chunk.webm');
  form.append('model', config.model);
  if (opts.language?.trim()) form.append('language', opts.language.trim());
  if (opts.prompt?.trim()) form.append('prompt', opts.prompt.trim().slice(-400));

  const headers: Record<string, string> = {};
  if (config.apiKey.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;

  const response = await fetchWithTimeout(
    fetchImpl,
    endpoint,
    { method: 'POST', headers, body: form },
    timeoutMs,
  );

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const error = classifyHttpError(response.status, body, label, config.apiKey);
    if (response.status === 404) {
      throw new TranslateError(
        `${error.message}。提示：DashScope/百炼没有 /audio/transcriptions 端点；请在设置 → 语音识别把“接口协议”改为 DashScope Qwen-ASR，并将模型填为 qwen3-asr-flash。`,
        error.code,
      );
    }
    throw error;
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new TranslateError('转写接口返回的不是有效 JSON', 'invalid_response');
  }
  if (!data || typeof data !== 'object' || !('text' in data) || typeof data.text !== 'string') {
    throw new TranslateError('转写接口返回中缺少 text 字段', 'invalid_response');
  }
  return data.text.trim();
}

/**
 * DashScope Qwen-ASR (e.g. qwen3-asr-flash) is exposed through OpenAI-compatible
 * /chat/completions with an `input_audio` Data URI part, not /audio/transcriptions.
 */
async function transcribeDashScopeChat(
  config: ApiConfigLike,
  audio: Blob,
  opts: TranscribeOptions,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<string> {
  const endpoint = normalizeChatCompletionsUrl(config.baseUrl);
  const label = describeEndpoint(endpoint);
  const dataUri = await blobToDataUri(audio);

  const asrOptions: Record<string, unknown> = { enable_itn: false };
  if (opts.language?.trim()) asrOptions.language = opts.language.trim();

  // A previous-transcript system message can make Qwen-ASR echo the prompt on
  // non-speech audio, so it is omitted here; translation still gets full context.
  const response = await fetchWithTimeout(
    fetchImpl,
    endpoint,
    {
      method: 'POST',
      headers: authHeaders(config.apiKey),
      body: JSON.stringify({
        model: config.model,
        stream: false,
        messages: [
          {
            role: 'user',
            content: [{ type: 'input_audio', input_audio: { data: dataUri } }],
          },
        ],
        asr_options: asrOptions,
      }),
    },
    timeoutMs,
  );

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const error = classifyHttpError(response.status, body, label, config.apiKey);
    if (response.status === 404) {
      throw new TranslateError(
        `${error.message}。提示：DashScope Qwen-ASR 的模型名请填 qwen3-asr-flash。`,
        error.code,
      );
    }
    throw error;
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new TranslateError('转写接口返回的不是有效 JSON', 'invalid_response');
  }
  const content = extractContent(data).trim();
  if (!content) {
    throw new TranslateError('转写接口返回内容为空', 'invalid_response');
  }
  return content;
}

/** Transcribe an audio blob using the selected ASR protocol. */
export async function transcribeAudio(
  config: ApiConfigLike,
  audio: Blob,
  opts: TranscribeOptions = {},
): Promise<string> {
  assertConfig(config);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? TRANSCRIBE_TIMEOUT_MS;
  if (opts.protocol === 'dashscope-chat') {
    return transcribeDashScopeChat(config, audio, opts, fetchImpl, timeoutMs);
  }
  return transcribeOpenAiAudio(config, audio, opts, fetchImpl, timeoutMs);
}

/** Small ping used by the options page "test connection" button. */
export async function testConnection(
  config: ApiConfigLike,
  opts: RequestOptions = {},
): Promise<string> {
  const reply = await chatComplete(
    config,
    [
      { role: 'system', content: 'You are a connectivity test. Reply with exactly: OK' },
      { role: 'user', content: 'ping' },
    ],
    { ...opts, temperature: 0, timeoutMs: opts.timeoutMs ?? 25_000 },
  );
  return reply.slice(0, 120);
}
