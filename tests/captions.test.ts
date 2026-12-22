import { describe, expect, it } from 'vitest';
import {
  parseCaptionPayload,
  parseJson3,
  parseTimedtextXml,
  parseVtt,
} from '@/core/captions/parse';
import {
  buildCaptionData,
  dedupeRolling,
  findActiveSentenceIndex,
  mergeIntoSentences,
  normalizeCues,
} from '@/core/captions/clean';
import type { RawCue } from '@/shared/types';

function json3(events: unknown[]): string {
  return JSON.stringify({ wireMagic: 'pb3', events });
}

describe('parseJson3', () => {
  it('parses events, strips markup and decodes entities', () => {
    const raw = json3([
      {
        tStartMs: 1000,
        dDurationMs: 2000,
        segs: [{ utf8: 'Hello &amp; ' }, { utf8: '<b>world</b> &#39;x&#39;' }],
      },
      { tStartMs: 4000, dDurationMs: 1000, segs: [{ utf8: '\n' }] },
      { tStartMs: 5000, dDurationMs: 1000, aAppend: 1, segs: [{ utf8: 'appended' }] },
    ]);
    expect(parseJson3(raw)).toEqual([
      { start: 1, end: 3, text: "Hello & world 'x'" },
    ]);
  });

  it('returns an empty list for malformed or empty payloads', () => {
    expect(parseJson3('')).toEqual([]);
    expect(parseJson3('not json')).toEqual([]);
    expect(parseJson3('{}')).toEqual([]);
  });
});

describe('parseTimedtextXml', () => {
  it('parses srv1 <text start dur>', () => {
    const xml = '<transcript><text start="1.5" dur="2">Hello &amp; <b>world</b></text><text start="4">Next</text></transcript>';
    expect(parseTimedtextXml(xml)).toEqual([
      { start: 1.5, end: 3.5, text: 'Hello & world' },
      { start: 4, end: 6, text: 'Next' },
    ]);
  });

  it('parses srv3 <p t d> with millisecond timestamps', () => {
    const xml = '<timedtext format="3"><body><p t="1000" d="2000"><s>Hi</s><s> there</s></p><p t="3500" d="900"><s>bye</s><br/><s>now</s></p></body></timedtext>';
    expect(parseTimedtextXml(xml)).toEqual([
      { start: 1, end: 3, text: 'Hi there' },
      { start: 3.5, end: 4.4, text: 'bye now' },
    ]);
  });
});

describe('parseVtt', () => {
  it('parses cues with tags and variable-length timestamps', () => {
    const vtt = `WEBVTT

00:01.000 --> 00:03.500
<v Speaker>Hello</v> <c>world</c>

00:00:04.000 --> 00:00:05.000
second line
continued`;
    expect(parseVtt(vtt)).toEqual([
      { start: 1, end: 3.5, text: 'Hello world' },
      { start: 4, end: 5, text: 'second line continued' },
    ]);
  });
});

describe('parseCaptionPayload', () => {
  it('auto-detects json3, XML and VTT', () => {
    expect(parseCaptionPayload(json3([{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'a' }] }]))).toHaveLength(1);
    expect(parseCaptionPayload('<transcript><text start="0" dur="1">a</text></transcript>')).toHaveLength(1);
    expect(parseCaptionPayload('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\na')).toHaveLength(1);
    expect(parseCaptionPayload({})).toEqual([]);
  });
});

describe('normalizeCues', () => {
  it('trims, filters, sorts and fixes zero-length cues', () => {
    const cues: RawCue[] = [
      { start: 5, end: 4, text: '  late   cue ' },
      { start: 0, end: 2, text: '   ' },
      { start: 1, end: 2, text: 'first' },
    ];
    expect(normalizeCues(cues)).toEqual([
      { start: 1, end: 2, text: 'first' },
      { start: 5, end: 5.4, text: 'late cue' },
    ]);
  });
});

describe('dedupeRolling', () => {
  it('collapses cumulative ASR cues into one cue', () => {
    const cues: RawCue[] = [
      { start: 0, end: 0.8, text: 'all' },
      { start: 0.4, end: 1.3, text: 'all right' },
      { start: 0.8, end: 2.0, text: 'all right so' },
      { start: 1.8, end: 2.8, text: 'here we are' },
    ];
    expect(dedupeRolling(cues)).toEqual([
      { start: 0, end: 2.0, text: 'all right so' },
      { start: 1.8, end: 2.8, text: 'here we are' },
    ]);
  });

  it('drops shorter prefixes and near-duplicate refreshes', () => {
    const cues: RawCue[] = [
      { start: 0, end: 2, text: 'hello world' },
      { start: 0.1, end: 1.5, text: 'hello' },
      { start: 2.1, end: 3, text: 'hello world!' },
    ];
    const out = dedupeRolling(cues);
    expect(out).toHaveLength(1);
    expect(out[0]!.text).toBe('hello world!');
    expect(out[0]!.end).toBe(3);
  });

  it('keeps separate non-overlapping captions untouched', () => {
    const cues: RawCue[] = [
      { start: 0, end: 1.5, text: 'one' },
      { start: 2, end: 3, text: 'two' },
      { start: 5, end: 6, text: 'three' },
    ];
    expect(dedupeRolling(cues)).toEqual(cues);
  });
});

describe('mergeIntoSentences', () => {
  it('joins cues into sentences split by punctuation, pauses and length', () => {
    const cues: RawCue[] = [
      { start: 0, end: 1, text: 'Hello' },
      { start: 1.1, end: 2, text: 'world.' },
      { start: 2.9, end: 3.5, text: 'Next cue' },
      { start: 4.0, end: 5.0, text: 'continues here.' },
    ];
    expect(mergeIntoSentences(cues)).toEqual([
      { id: 0, start: 0, end: 2, text: 'Hello world.' },
      { id: 1, start: 2.9, end: 5.0, text: 'Next cue continues here.' },
    ]);
  });

  it('splits long unpunctuated speech at maxSentenceChars', () => {
    const cues: RawCue[] = [
      { start: 0, end: 1, text: 'aaaaa' },
      { start: 1, end: 2, text: 'bbbbb' },
      { start: 2, end: 3, text: 'ccccc' },
    ];
    const sentences = mergeIntoSentences(cues, { maxSentenceChars: 8 });
    expect(sentences.map((s) => s.text)).toEqual(['aaaaa bbbbb', 'ccccc']);
    expect(sentences[1]!.id).toBe(1);
  });

  it('joins CJK cues without inserting spaces', () => {
    const cues: RawCue[] = [
      { start: 0, end: 1, text: '今天天气' },
      { start: 1, end: 2, text: '很好。' },
    ];
    expect(mergeIntoSentences(cues)[0]!.text).toBe('今天天气很好。');
  });
});

describe('buildCaptionData + findActiveSentenceIndex', () => {
  const raw: RawCue[] = [
    { start: 0, end: 1, text: 'First' },
    { start: 1, end: 2, text: 'sentence.' },
    { start: 4, end: 5, text: 'Second' },
    { start: 5, end: 6, text: 'sentence.' },
  ];

  it('builds sentences with sequential ids', () => {
    const data = buildCaptionData(raw);
    expect(data.sentences).toEqual([
      { id: 0, start: 0, end: 2, text: 'First sentence.' },
      { id: 1, start: 4, end: 6, text: 'Second sentence.' },
    ]);
  });

  it('finds the active sentence and tolerates tiny gaps', () => {
    const { sentences } = buildCaptionData(raw);
    expect(findActiveSentenceIndex(sentences, 0.5)).toBe(0);
    expect(findActiveSentenceIndex(sentences, 2.2)).toBe(0);
    expect(findActiveSentenceIndex(sentences, 3.0)).toBe(-1);
    expect(findActiveSentenceIndex(sentences, 4.5)).toBe(1);
    expect(findActiveSentenceIndex(sentences, 6.2)).toBe(1);
    expect(findActiveSentenceIndex(sentences, 7.0)).toBe(-1);
    expect(findActiveSentenceIndex(sentences, 0)).toBe(0);
    expect(findActiveSentenceIndex([], 1)).toBe(-1);
  });
});
