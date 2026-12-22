import { describe, expect, it } from 'vitest';
import {
  isContentMessage,
  parseTranslateResponse,
  toPlayerInfo,
} from '@/content/protocol';

describe('parseTranslateResponse', () => {
  it('accepts successful items and drops invalid entries', () => {
    const result = parseTranslateResponse({
      ok: true,
      cached: true,
      items: [
        { id: 0, text: '你好' },
        { id: 'bad', text: 'x' },
        { id: 1, text: '' },
        null,
        { id: 2, text: '世界' },
      ],
    });
    expect(result).toEqual({
      ok: true,
      cached: true,
      items: [
        { id: 0, text: '你好' },
        { id: 2, text: '世界' },
      ],
    });
  });

  it('normalizes failures and unknown error codes', () => {
    expect(
      parseTranslateResponse({ ok: false, errorCode: 'auth', error: 'bad key' }),
    ).toEqual({ ok: false, errorCode: 'auth', error: 'bad key' });
    expect(
      parseTranslateResponse({ ok: false, errorCode: 'weird', error: 'oops' }),
    ).toEqual({ ok: false, errorCode: 'other', error: 'oops' });
    expect(parseTranslateResponse(undefined)).toEqual({
      ok: false,
      errorCode: 'other',
      error: '翻译服务无响应',
    });
    expect(parseTranslateResponse({ ok: false })).toEqual({
      ok: false,
      errorCode: 'other',
      error: '翻译失败',
    });
  });
});

describe('toPlayerInfo', () => {
  it('normalizes valid player state and caption tracks', () => {
    const info = toPlayerInfo({
      videoId: 'abc',
      pageKind: 'watch',
      title: 'Title',
      channel: 'Channel',
      description: 'Desc',
      defaultCaptionLanguage: 'en',
      currentTime: 12.5,
      duration: 300,
      isAd: false,
      tracks: [
        {
          baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=en&kind=asr',
          languageCode: 'en',
          kind: 'asr',
          name: 'English (auto)',
        },
        {
          baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=en&tlang=zh',
          languageCode: 'en',
          isTranslated: true,
          name: 'Chinese',
        },
        { name: 'missing language' },
        'garbage',
      ],
    });
    expect(info).not.toBeNull();
    expect(info!.videoId).toBe('abc');
    expect(info!.pageKind).toBe('watch');
    expect(info!.tracks).toHaveLength(2);
    expect(info!.tracks[0]).toMatchObject({
      languageCode: 'en',
      kind: 'asr',
      isTranslated: false,
    });
    expect(info!.tracks[1]!.isTranslated).toBe(true);
  });

  it('falls back safely for missing/unknown fields', () => {
    const info = toPlayerInfo({ pageKind: 'weird', tracks: 'nope' });
    expect(info).not.toBeNull();
    expect(info!.pageKind).toBe('other');
    expect(info!.tracks).toEqual([]);
    expect(info!.currentTime).toBe(0);
    expect(info!.isAd).toBe(false);
    expect(toPlayerInfo(null)).toBeNull();
    expect(toPlayerInfo('x')).toBeNull();
  });
});

describe('isContentMessage', () => {
  it('requires target=content and a string type', () => {
    expect(isContentMessage({ target: 'content', type: 'GET_STATE' })).toBe(true);
    expect(isContentMessage({ target: 'background', type: 'GET_STATE' })).toBe(false);
    expect(isContentMessage({ target: 'content' })).toBe(false);
    expect(isContentMessage(null)).toBe(false);
    expect(isContentMessage([])).toBe(false);
  });
});
