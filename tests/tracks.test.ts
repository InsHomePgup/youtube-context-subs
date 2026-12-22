import { describe, expect, it } from 'vitest';
import {
  normalizeTrackFromPlayer,
  selectPreferredTrack,
  trackKey,
  trackMatchesUrl,
} from '@/core/captions/tracks';
import type { CaptionTrackInfo } from '@/shared/types';

function track(partial: Partial<CaptionTrackInfo>): CaptionTrackInfo {
  return {
    baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=en',
    languageCode: 'en',
    kind: '',
    name: 'English',
    isTranslated: false,
    ...partial,
  };
}

describe('normalizeTrackFromPlayer', () => {
  it('reads names from simpleText and runs', () => {
    const simple = normalizeTrackFromPlayer({
      baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=en',
      languageCode: 'en',
      name: { simpleText: 'English' },
    });
    expect(simple.name).toBe('English');
    expect(simple.kind).toBe('');
    expect(simple.isTranslated).toBe(false);

    const runs = normalizeTrackFromPlayer({
      baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=ja&kind=asr',
      name: { runs: [{ text: 'Japanese ' }, { text: '(auto)' }] },
    });
    expect(runs.name).toBe('Japanese (auto)');
    expect(runs.languageCode).toBe('ja');
    expect(runs.kind).toBe('asr');
  });

  it('marks tlang machine translations and derives missing lang from the URL', () => {
    const translated = normalizeTrackFromPlayer({
      baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=en&tlang=zh-Hans',
    });
    expect(translated.isTranslated).toBe(true);
    expect(translated.languageCode).toBe('en');
  });

  it('tracks vssId', () => {
    const t = normalizeTrackFromPlayer({
      baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=en',
      vssId: '.en',
      name: 'English',
    });
    expect(t.vssId).toBe('.en');
  });
});

describe('selectPreferredTrack', () => {
  const humanEn = track({ languageCode: 'en', kind: '', name: 'English' });
  const asrEn = track({ languageCode: 'en', kind: 'asr', name: 'English (auto)' });
  const humanJa = track({
    languageCode: 'ja',
    kind: '',
    name: '日本語',
    baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=ja',
  });

  it('returns undefined when only machine-translated tracks exist', () => {
    expect(selectPreferredTrack([track({ isTranslated: true })])).toBeUndefined();
    expect(selectPreferredTrack([])).toBeUndefined();
  });

  it('honours an explicitly preferred key', () => {
    expect(selectPreferredTrack([humanEn, humanJa], { preferredKey: trackKey(humanJa) })).toBe(
      humanJa,
    );
  });

  it('prefers human captions of the default audio language over ASR', () => {
    expect(
      selectPreferredTrack([humanJa, asrEn, humanEn], { defaultAudioLanguage: 'en' }),
    ).toBe(humanEn);
  });

  it('falls back to ASR of the default audio language', () => {
    expect(
      selectPreferredTrack([humanJa, asrEn], { defaultAudioLanguage: 'en-US' }),
    ).toBe(asrEn);
  });

  it('falls back to any human track, then any ASR', () => {
    expect(selectPreferredTrack([asrEn, humanJa], { defaultAudioLanguage: 'fr' })).toBe(humanJa);
    expect(selectPreferredTrack([asrEn], { defaultAudioLanguage: 'fr' })).toBe(asrEn);
  });
});

describe('trackMatchesUrl', () => {
  const en = track({
    baseUrl: 'https://www.youtube.com/api/timedtext?v=abc&lang=en&kind=asr',
    languageCode: 'en',
    kind: 'asr',
  });

  it('matches lang, kind and video id', () => {
    expect(
      trackMatchesUrl(en, 'https://www.youtube.com/api/timedtext?v=abc&lang=en&kind=asr&fmt=json3'),
    ).toBe(true);
  });

  it('rejects machine-translated and mismatched captures', () => {
    expect(
      trackMatchesUrl(en, 'https://www.youtube.com/api/timedtext?v=abc&lang=en&kind=asr&tlang=zh'),
    ).toBe(false);
    expect(
      trackMatchesUrl(en, 'https://www.youtube.com/api/timedtext?v=abc&lang=ja&kind=asr'),
    ).toBe(false);
    expect(
      trackMatchesUrl(en, 'https://www.youtube.com/api/timedtext?v=abc&lang=en'),
    ).toBe(false);
    expect(
      trackMatchesUrl(en, 'https://www.youtube.com/api/timedtext?v=other&lang=en&kind=asr'),
    ).toBe(false);
  });

  it('does not match unrelated URLs', () => {
    expect(trackMatchesUrl(en, 'not a url')).toBe(false);
    expect(trackMatchesUrl(en, 'https://www.youtube.com/api/timedtext?v=abc&lang=en&kind=asr&fmt=vtt')).toBe(true);
  });
});
