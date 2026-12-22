import { describe, expect, it } from 'vitest';
import {
  buildMessages,
  buildSystemPrompt,
  buildUserPayload,
  parseTranslationArray,
  PromptParseError,
} from '@/core/translate/prompt';

describe('buildSystemPrompt', () => {
  it('names the target language and requires a JSON array', () => {
    const prompt = buildSystemPrompt('zh-CN');
    expect(prompt).toContain('简体中文');
    expect(prompt).toContain('JSON array');
    expect(prompt).toContain('prompt_version=');
  });

  it('supports other target languages', () => {
    expect(buildSystemPrompt('ja')).toContain('日本語');
  });
});

describe('buildUserPayload', () => {
  it('includes video metadata, glossary, previous pairs and look-ahead', () => {
    const payload = buildUserPayload({
      targetLang: 'zh-CN',
      sourceLang: 'en',
      video: {
        title: 'T',
        channel: 'C',
        description: 'x'.repeat(1000),
      },
      glossary: { agent: '智能体', '': 'bad' },
      previous: [
        { src: 'one', tgt: '一' },
        { src: 'two' },
      ],
      next: ['three'],
      items: [{ id: 3, text: 'four' }],
    }) as {
      context: {
        sourceLanguage: string;
        video: { title: string; description: string };
        glossary: Record<string, string>;
        previous: Array<{ source: string; translation?: string }>;
        next: string[];
      };
      items: Array<{ id: number; text: string }>;
    };

    expect(payload.context.sourceLanguage).toBe('en');
    expect(payload.context.video.title).toBe('T');
    expect(payload.context.video.description.length).toBeLessThanOrEqual(320);
    expect(payload.context.glossary).toEqual({ agent: '智能体' });
    expect(payload.context.previous).toEqual([
      { source: 'one', translation: '一' },
      { source: 'two' },
    ]);
    expect(payload.context.next).toEqual(['three']);
    expect(payload.items).toEqual([{ id: 3, text: 'four' }]);
  });

  it('keeps the payload compact when context is absent', () => {
    const payload = buildUserPayload({
      targetLang: 'zh-CN',
      items: [{ id: 0, text: 'hello' }],
    }) as { context: Record<string, unknown> };
    expect(payload.context).toEqual({});
  });

  it('caps previous and look-ahead context', () => {
    const previous = Array.from({ length: 10 }, (_, i) => ({ src: `s${i}`, tgt: `t${i}` }));
    const next = Array.from({ length: 10 }, (_, i) => `n${i}`);
    const payload = buildUserPayload({
      targetLang: 'zh-CN',
      previous,
      next,
      items: [{ id: 0, text: 'x' }],
    }) as {
      context: {
        previous: Array<{ source: string }>;
        next: string[];
      };
    };
    expect(payload.context.previous.map((p) => p.source)).toEqual(['s6', 's7', 's8', 's9']);
    expect(payload.context.next).toEqual(['n0', 'n1', 'n2']);
  });
});

describe('buildMessages', () => {
  it('produces system + user messages containing the items', () => {
    const messages = buildMessages({
      targetLang: 'zh-CN',
      items: [{ id: 7, text: 'hello world' }],
    });
    expect(messages).toHaveLength(2);
    expect(messages[0]!.role).toBe('system');
    expect(messages[1]!.role).toBe('user');
    expect(messages[1]!.content).toContain('hello world');
  });
});

describe('parseTranslationArray', () => {
  it('parses a direct JSON array in the expected order', () => {
    const result = parseTranslationArray(
      '[{"id":1,"text":"二"},{"id":0,"text":"一"}]',
      [0, 1],
    );
    expect(result.missing).toEqual([]);
    expect(result.items).toEqual([
      { id: 0, text: '一' },
      { id: 1, text: '二' },
    ]);
  });

  it('strips markdown fences and surrounding prose', () => {
    const content = 'Sure:\n```json\n[{"id":0,"text":"你好"}]\n```\nThanks';
    const result = parseTranslationArray(content, [0]);
    expect(result.items).toEqual([{ id: 0, text: '你好' }]);
  });

  it('finds a JSON array embedded after prose without fences', () => {
    const result = parseTranslationArray('Here you go: [{"id":0,"text":"好"}] done', [0]);
    expect(result.items).toEqual([{ id: 0, text: '好' }]);
  });

  it('accepts wrapped objects and alternate text keys', () => {
    const content = JSON.stringify({
      items: [{ id: '0', translation: '甲' }, { sentence_id: 1, text: '乙' }],
    });
    const result = parseTranslationArray(content, [0, 1]);
    expect(result.items).toEqual([
      { id: 0, text: '甲' },
      { id: 1, text: '乙' },
    ]);
  });

  it('accepts an id→text object map', () => {
    const content = JSON.stringify({ '0': '甲', '1': '乙' });
    const result = parseTranslationArray(content, [0, 1]);
    expect(result.items).toEqual([
      { id: 0, text: '甲' },
      { id: 1, text: '乙' },
    ]);
  });

  it('reports missing ids instead of guessing', () => {
    const result = parseTranslationArray('[{"id":0,"text":"一"}]', [0, 1, 2]);
    expect(result.items).toEqual([{ id: 0, text: '一' }]);
    expect(result.missing).toEqual([1, 2]);
  });

  it('ignores entries with empty text', () => {
    const result = parseTranslationArray(
      '[{"id":0,"text":"  "},{"id":1,"text":"ok"}]',
      [0, 1],
    );
    expect(result.items).toEqual([{ id: 1, text: 'ok' }]);
    expect(result.missing).toEqual([0]);
  });

  it('throws on non-JSON output', () => {
    expect(() => parseTranslationArray('I cannot help with that.', [0])).toThrow(
      PromptParseError,
    );
    expect(() => parseTranslationArray('', [0])).toThrow(PromptParseError);
  });

  it('throws when JSON contains no matching ids', () => {
    expect(() => parseTranslationArray('[{"id":99,"text":"x"}]', [0, 1])).toThrow(
      PromptParseError,
    );
  });
});
