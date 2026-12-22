import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '@/shared/constants';
import {
  collectPermissionOrigins,
  isApiConfigured,
  isAsrConfigured,
  mergePartialSettings,
  mergeSettings,
  parseGlossary,
  resolveAsrConfig,
} from '@/core/storage/settings';

describe('mergeSettings', () => {
  it('returns defaults for empty/garbage input', () => {
    expect(mergeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(mergeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(mergeSettings('garbage')).toEqual(DEFAULT_SETTINGS);
  });

  it('merges partial input and clamps numeric ranges', () => {
    const merged = mergeSettings({
      targetLang: '',
      api: { baseUrl: ' https://x.test/v1 ', apiKey: ' k ', model: ' m ' },
      display: {
        mode: 'weird',
        fontSize: 999,
        bottomPercent: -5,
        textOpacity: 0,
        backgroundOpacity: 5,
        hideNativeCaptions: 'yes',
      },
      context: { prefetchAheadBatches: 99, enabled: false },
      batch: { maxSentences: 0, maxChars: 1_000_000 },
    });
    expect(merged.targetLang).toBe(DEFAULT_SETTINGS.targetLang);
    expect(merged.api).toEqual({
      baseUrl: 'https://x.test/v1',
      apiKey: 'k',
      model: 'm',
    });
    expect(merged.display.mode).toBe('bilingual');
    expect(merged.display.fontSize).toBe(64);
    expect(merged.display.bottomPercent).toBe(0);
    expect(merged.display.textOpacity).toBe(0.3);
    expect(merged.display.backgroundOpacity).toBe(0.95);
    expect(merged.display.hideNativeCaptions).toBe(
      DEFAULT_SETTINGS.display.hideNativeCaptions,
    );
    expect(merged.context.enabled).toBe(false);
    expect(merged.context.prefetchAheadBatches).toBe(5);
    expect(merged.batch.maxSentences).toBe(1);
    expect(merged.batch.maxChars).toBe(4000);
  });

  it('keeps valid display mode translated', () => {
    expect(
      mergeSettings({ display: { mode: 'translated' } }).display.mode,
    ).toBe('translated');
    expect(mergeSettings({ display: { showTranscript: true } }).display.showTranscript).toBe(true);
    expect(mergeSettings({}).display.showTranscript).toBe(false);
  });
});

describe('mergePartialSettings', () => {
  it('merges only provided fields over current settings', () => {
    const current = mergeSettings({
      targetLang: 'ja',
      enabled: false,
      api: { baseUrl: 'https://old.test/v1', apiKey: 'old-key', model: 'old-model' },
      display: { fontSize: 40, mode: 'translated', showTranscript: true },
      context: { glossaryText: 'a=甲' },
    });
    const merged = mergePartialSettings(current, {
      api: {
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiKey: 'new-key',
        model: 'deepseek-v4.1-flash',
      },
      display: { fontSize: 22 },
    });
    expect(merged.api).toEqual({
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      apiKey: 'new-key',
      model: 'deepseek-v4.1-flash',
    });
    expect(merged.targetLang).toBe('ja');
    expect(merged.enabled).toBe(false);
    expect(merged.display.fontSize).toBe(22);
    expect(merged.display.mode).toBe('translated');
    expect(merged.display.showTranscript).toBe(true);
    expect(merged.context.glossaryText).toBe('a=甲');
  });

  it('falls back to current values for missing/invalid fields and garbage input', () => {
    const current = mergeSettings({
      targetLang: 'ko',
      display: { mode: 'translated', fontSize: 33 },
      api: { baseUrl: 'https://keep.test/v1', apiKey: 'keep', model: 'keep-model' },
    });
    const merged = mergePartialSettings(current, {
      display: { mode: 'invalid', fontSize: 999 },
      api: { model: 'only-model' },
    });
    expect(merged.targetLang).toBe('ko');
    expect(merged.display.mode).toBe('translated');
    expect(merged.display.fontSize).toBe(64);
    expect(merged.api).toEqual({
      baseUrl: 'https://keep.test/v1',
      apiKey: 'keep',
      model: 'only-model',
    });
    expect(mergePartialSettings(current, 'garbage')).toEqual(current);
    expect(mergePartialSettings(current, null)).toEqual(current);
  });
});

describe('ASR protocol settings', () => {
  it('defaults to openai-transcriptions and validates explicit values', () => {
    expect(mergeSettings({}).asr.protocol).toBe('openai-transcriptions');
    expect(mergeSettings({ asr: { protocol: 'dashscope-chat' } }).asr.protocol).toBe(
      'dashscope-chat',
    );
    expect(mergeSettings({ asr: { protocol: 'bogus' } }).asr.protocol).toBe(
      'openai-transcriptions',
    );
  });

  it('keeps the current protocol on partial merges when absent', () => {
    const current = mergeSettings({
      asr: { protocol: 'dashscope-chat', model: 'qwen3-asr-flash' },
    });
    const merged = mergePartialSettings(current, { api: { model: 'x' } });
    expect(merged.asr.protocol).toBe('dashscope-chat');
    expect(merged.asr.model).toBe('qwen3-asr-flash');
  });
});

describe('parseGlossary', () => {
  it('parses = and full-width ＝ lines, ignores junk', () => {
    const glossary = parseGlossary(
      '\nOpenAI=OpenAI\n agent = 智能体 \nprompt＝提示词\nbad line\na=b=c\n=x\ny=\n',
    );
    expect(glossary).toEqual({
      OpenAI: 'OpenAI',
      agent: '智能体',
      prompt: '提示词',
      a: 'b=c',
    });
  });

  it('returns an empty map for blank input', () => {
    expect(parseGlossary('')).toEqual({});
  });
});

describe('API configuration helpers', () => {
  it('requires base URL and model, key optional for local endpoints', () => {
    expect(isApiConfigured({ baseUrl: '', apiKey: 'k', model: 'm' })).toBe(false);
    expect(isApiConfigured({ baseUrl: 'http://localhost:11434/v1', apiKey: '', model: 'qwen' })).toBe(true);
  });

  it('resolves ASR config from translation API when reusing', () => {
    const settings = mergeSettings({
      api: { baseUrl: 'https://a.test/v1', apiKey: 'key', model: 'chat' },
      asr: { reuseTranslationApi: true, model: '' },
    });
    expect(resolveAsrConfig(settings)).toEqual({
      baseUrl: 'https://a.test/v1',
      apiKey: 'key',
      model: 'whisper-1',
    });
  });

  it('uses separate ASR config when not reusing', () => {
    const settings = mergeSettings({
      api: { baseUrl: 'https://a.test/v1', apiKey: 'key', model: 'chat' },
      asr: {
        reuseTranslationApi: false,
        baseUrl: 'https://asr.test/v1',
        apiKey: 'asr-key',
        model: 'whisper-large-v3',
      },
    });
    expect(resolveAsrConfig(settings)).toEqual({
      baseUrl: 'https://asr.test/v1',
      apiKey: 'asr-key',
      model: 'whisper-large-v3',
    });
    expect(isAsrConfigured(settings)).toBe(true);
  });

  it('reports ASR as unconfigured when separate URL is missing', () => {
    const settings = mergeSettings({
      asr: { reuseTranslationApi: false, baseUrl: '', model: 'whisper-1' },
    });
    expect(isAsrConfigured(settings)).toBe(false);
  });
});

describe('collectPermissionOrigins', () => {
  it('collects api + separate asr origins without duplicates', () => {
    const settings = mergeSettings({
      api: { baseUrl: 'https://api.openai.com/v1', model: 'gpt' },
      asr: {
        reuseTranslationApi: false,
        baseUrl: 'http://localhost:8000/v1',
        model: 'whisper-1',
      },
    });
    expect(collectPermissionOrigins(settings)).toEqual([
      'https://api.openai.com/*',
      'http://localhost/*',
    ]);
  });

  it('omits ASR origin when reusing translation API', () => {
    const settings = mergeSettings({
      api: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    });
    expect(collectPermissionOrigins(settings)).toEqual(['https://api.deepseek.com/*']);
  });
});
