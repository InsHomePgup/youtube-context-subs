import { describe, expect, it } from 'vitest';
import {
  chatComplete,
  classifyHttpError,
  testConnection,
  transcribeAudio,
  translateBatch,
  TranslateError,
} from '@/core/translate/client';
import type { TranslateBatchPayload } from '@/shared/types';

const CONFIG = {
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'sk-secret',
  model: 'test-model',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function reply(content: unknown): Response {
  return jsonResponse({ choices: [{ message: { content } }] });
}

describe('chatComplete', () => {
  it('calls the normalized endpoint and returns message content', async () => {
    let calledUrl = '';
    let calledInit: RequestInit | undefined;
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calledUrl = String(url);
      calledInit = init;
      return reply('hello');
    }) as typeof fetch;

    const content = await chatComplete(
      CONFIG,
      [{ role: 'user', content: 'hi' }],
      { fetchImpl },
    );
    expect(content).toBe('hello');
    expect(calledUrl).toBe('https://api.example.com/v1/chat/completions');
    const headers = calledInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk-secret');
    const body = JSON.parse(String(calledInit?.body)) as {
      model: string;
      messages: unknown[];
      temperature: number;
    };
    expect(body.model).toBe('test-model');
    expect(body.messages).toHaveLength(1);
    expect(body.temperature).toBe(0.2);
  });

  it('omits the Authorization header when the API key is empty (local servers)', async () => {
    let headers: Record<string, string> = {};
    const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      headers = init?.headers as Record<string, string>;
      return reply('ok');
    }) as typeof fetch;
    await chatComplete({ ...CONFIG, apiKey: '' }, [{ role: 'user', content: 'hi' }], {
      fetchImpl,
    });
    expect(headers.Authorization).toBeUndefined();
  });

  it('supports array-style content parts', async () => {
    const fetchImpl = (async () =>
      reply([
        { type: 'text', text: 'part1' },
        { type: 'text', text: ' part2' },
      ])) as typeof fetch;
    const content = await chatComplete(
      CONFIG,
      [{ role: 'user', content: 'hi' }],
      { fetchImpl },
    );
    expect(content).toBe('part1 part2');
  });

  it('maps HTTP errors to typed codes without leaking the API key', async () => {
    const fetchImpl = (async () =>
      jsonResponse({ error: { message: 'bad key sk-secret' } }, 401)) as typeof fetch;
    await expect(
      chatComplete(CONFIG, [{ role: 'user', content: 'hi' }], { fetchImpl }),
    ).rejects.toMatchObject({ name: 'TranslateError', code: 'auth' });
    try {
      await chatComplete(CONFIG, [{ role: 'user', content: 'hi' }], { fetchImpl });
    } catch (err) {
      expect((err as Error).message).not.toContain('sk-secret');
      expect((err as Error).message).toContain('api.example.com');
    }
  });

  it('reports network and timeout failures', async () => {
    const netFetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    await expect(
      chatComplete(CONFIG, [{ role: 'user', content: 'hi' }], { fetchImpl: netFetch }),
    ).rejects.toMatchObject({ code: 'network' });

    const hangingFetch = ((_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('Aborted', 'AbortError')),
        );
      })) as typeof fetch;
    await expect(
      chatComplete(CONFIG, [{ role: 'user', content: 'hi' }], {
        fetchImpl: hangingFetch,
        timeoutMs: 20,
      }),
    ).rejects.toMatchObject({ code: 'timeout' });
  });

  it('rejects invalid configuration before fetching', async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return reply('x');
    }) as typeof fetch;
    await expect(
      chatComplete({ ...CONFIG, baseUrl: '' }, [{ role: 'user', content: 'x' }], {
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'missing_config' });
    expect(called).toBe(false);
  });

  it('rejects malformed JSON and empty content', async () => {
    const badJson = (async () => new Response('not json', { status: 200 })) as typeof fetch;
    await expect(
      chatComplete(CONFIG, [{ role: 'user', content: 'x' }], { fetchImpl: badJson }),
    ).rejects.toMatchObject({ code: 'invalid_response' });

    const empty = (async () => jsonResponse({ choices: [{ message: { content: '  ' } }] })) as typeof fetch;
    await expect(
      chatComplete(CONFIG, [{ role: 'user', content: 'x' }], { fetchImpl: empty }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });
});

describe('classifyHttpError', () => {
  it('classifies status codes and provider messages', () => {
    expect(classifyHttpError(402, '', 'x').code).toBe('quota');
    expect(classifyHttpError(429, '', 'x').code).toBe('rate_limit');
    expect(classifyHttpError(404, '', 'x').code).toBe('not_found');
    expect(classifyHttpError(500, '', 'x').code).toBe('server');
    expect(classifyHttpError(400, '{"error":{"message":"bad param"}}', 'x').code).toBe(
      'invalid_request',
    );
    expect(
      classifyHttpError(
        400,
        '{"error":{"message":"This model maximum context length is 8192 tokens"}}',
        'x',
      ).code,
    ).toBe('context_length');
    expect(classifyHttpError(418, '', 'x').code).toBe('other');
  });
});

describe('translateBatch', () => {
  const payload: TranslateBatchPayload = {
    targetLang: 'zh-CN',
    items: [
      { id: 0, text: 'hello' },
      { id: 1, text: 'world' },
    ],
  };

  it('returns ordered translations from a single response', async () => {
    const fetchImpl = (async () =>
      reply(JSON.stringify([{ id: 1, text: '世界' }, { id: 0, text: '你好' }]))) as typeof fetch;
    const result = await translateBatch(CONFIG, payload, { fetchImpl });
    expect(result.items).toEqual([
      { id: 0, text: '你好' },
      { id: 1, text: '世界' },
    ]);
  });

  it('retries only the missing ids once', async () => {
    const requestItems: number[][] = [];
    let call = 0;
    const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: Array<{ content: string }>;
      };
      const userContent = body.messages[1]!.content;
      const itemsMatch = userContent.match(/"items":(\[[\s\S]*?\])/);
      const items = JSON.parse(itemsMatch![1]!) as Array<{ id: number }>;
      requestItems.push(items.map((it) => it.id));
      call += 1;
      if (call === 1) return reply(JSON.stringify([{ id: 0, text: '你好' }]));
      return reply(JSON.stringify([{ id: 1, text: '世界' }]));
    }) as typeof fetch;

    const result = await translateBatch(CONFIG, payload, { fetchImpl });
    expect(requestItems).toEqual([[0, 1], [1]]);
    expect(result.items).toEqual([
      { id: 0, text: '你好' },
      { id: 1, text: '世界' },
    ]);
  });

  it('fails when the retry still misses ids', async () => {
    const fetchImpl = (async () =>
      reply(JSON.stringify([{ id: 0, text: '你好' }]))) as typeof fetch;
    await expect(translateBatch(CONFIG, payload, { fetchImpl })).rejects.toMatchObject({
      code: 'invalid_response',
    });
  });

  it('returns an empty list for empty input without calling the API', async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return reply('[]');
    }) as typeof fetch;
    const result = await translateBatch(CONFIG, { ...payload, items: [] }, { fetchImpl });
    expect(result.items).toEqual([]);
    expect(called).toBe(false);
  });
});

describe('transcribeAudio', () => {
  it('posts multipart form data to /audio/transcriptions and parses text', async () => {
    let calledUrl = '';
    let form: FormData | null = null;
    let headers: Record<string, string> = {};
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calledUrl = String(url);
      form = init?.body as FormData;
      headers = init?.headers as Record<string, string>;
      return jsonResponse({ text: '  hello world  ' });
    }) as typeof fetch;

    const blob = new Blob(['fake-audio'], { type: 'audio/webm' });
    const text = await transcribeAudio(CONFIG, blob, {
      fetchImpl,
      language: 'en',
      prompt: 'previous words',
      filename: 'chunk.webm',
    });
    expect(text).toBe('hello world');
    expect(calledUrl).toBe('https://api.example.com/v1/audio/transcriptions');
    expect(headers.Authorization).toBe('Bearer sk-secret');
    expect(form).not.toBeNull();
    expect(form!.get('model')).toBe('test-model');
    expect(form!.get('language')).toBe('en');
    expect(form!.get('prompt')).toBe('previous words');
    expect(form!.get('file')).toBeInstanceOf(File);
  });

  it('throws typed errors for HTTP failures and missing text', async () => {
    const failing = (async () =>
      jsonResponse({ error: { message: 'model not found' } }, 404)) as typeof fetch;
    const blob = new Blob(['x'], { type: 'audio/webm' });
    await expect(transcribeAudio(CONFIG, blob, { fetchImpl: failing })).rejects.toMatchObject({
      code: 'not_found',
    });
    try {
      await transcribeAudio(CONFIG, blob, { fetchImpl: failing });
    } catch (err) {
      expect((err as Error).message).toContain('DashScope');
      expect((err as Error).message).toContain('qwen3-asr-flash');
    }

    const missingText = (async () => jsonResponse({})) as typeof fetch;
    await expect(
      transcribeAudio(CONFIG, blob, { fetchImpl: missingText }),
    ).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('supports DashScope Qwen-ASR via chat/completions input_audio', async () => {
    let calledUrl = '';
    let headers: Record<string, string> = {};
    let body: {
      model: string;
      stream: boolean;
      messages: Array<{
        role: string;
        content: Array<{ type: string; input_audio?: { data: string } }>;
      }>;
      asr_options: Record<string, unknown>;
    } | null = null;
    const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
      calledUrl = String(url);
      headers = init?.headers as Record<string, string>;
      body = JSON.parse(String(init?.body)) as typeof body;
      return jsonResponse({ choices: [{ message: { content: ' 你好 ' } }] });
    }) as typeof fetch;

    const blob = new Blob(['fake-audio'], { type: 'audio/webm;codecs=opus' });
    const text = await transcribeAudio(CONFIG, blob, {
      protocol: 'dashscope-chat',
      language: 'zh',
      prompt: 'previous words',
      fetchImpl,
    });

    expect(text).toBe('你好');
    expect(calledUrl).toBe('https://api.example.com/v1/chat/completions');
    expect(headers.Authorization).toBe('Bearer sk-secret');
    expect(body).not.toBeNull();
    expect(body!.model).toBe('test-model');
    expect(body!.stream).toBe(false);
    expect(body!.asr_options).toEqual({ enable_itn: false, language: 'zh' });
    expect(body!.messages).toHaveLength(1);
    expect(body!.messages[0]!.role).toBe('user');
    const part = body!.messages[0]!.content[0]!;
    expect(part.type).toBe('input_audio');
    const dataUri = part.input_audio!.data;
    expect(dataUri.startsWith('data:audio/webm;base64,')).toBe(true);
    expect(atob(dataUri.split(',')[1]!)).toBe('fake-audio');
  });
});

describe('testConnection', () => {
  it('returns a short reply and uses temperature 0', async () => {
    let temperature = -1;
    const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { temperature: number };
      temperature = body.temperature;
      return reply('OK');
    }) as typeof fetch;
    const result = await testConnection(CONFIG, { fetchImpl });
    expect(result).toBe('OK');
    expect(temperature).toBe(0);
  });
});

describe('TranslateError', () => {
  it('keeps its code', () => {
    const err = new TranslateError('msg', 'quota');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('TranslateError');
    expect(err.code).toBe('quota');
  });
});
