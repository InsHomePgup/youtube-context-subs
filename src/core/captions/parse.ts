import type { RawCue } from '@/shared/types';

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeEntities(text: string): string {
  return text
    .replace(/&(#x?[0-9a-f]+);/gi, (match, code: string) => {
      const isHex = code[1] === 'x' || code[1] === 'X';
      const parsed = Number.parseInt(isHex ? code.slice(2) : code.slice(1), isHex ? 16 : 10);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 0x10ffff) return match;
      try {
        return String.fromCodePoint(parsed);
      } catch {
        return match;
      }
    })
    .replace(/&([a-z]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
    .replace(/\\n/g, '\n');
}

function cleanText(text: string): string {
  return decodeEntities(text.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function readNumberAttr(attrs: string, name: string): number | undefined {
  const re = new RegExp(`\\b${name}="([^"]+)"`, 'i');
  const m = attrs.match(re);
  if (!m) return undefined;
  const value = Number(m[1]);
  return Number.isFinite(value) ? value : undefined;
}

/** Parse YouTube fmt=json3 payloads. */
export function parseJson3(raw: string | object): RawCue[] {
  let data: unknown;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      data = JSON.parse(trimmed);
    } catch {
      return [];
    }
  } else {
    data = raw;
  }

  if (!data || typeof data !== 'object' || !('events' in data) || !Array.isArray(data.events)) {
    return [];
  }

  const cues: RawCue[] = [];
  for (const ev of data.events) {
    if (!ev || typeof ev !== 'object') continue;
    if ('aAppend' in ev && ev.aAppend) continue;
    if (!('segs' in ev) || !Array.isArray(ev.segs)) continue;

    const startMs = 'tStartMs' in ev && typeof ev.tStartMs === 'number' ? ev.tStartMs : 0;
    const durMs = 'dDurationMs' in ev && typeof ev.dDurationMs === 'number' ? ev.dDurationMs : 0;

    const parts: string[] = [];
    for (const seg of ev.segs) {
      if (seg && typeof seg === 'object' && 'utf8' in seg && typeof seg.utf8 === 'string') {
        parts.push(seg.utf8);
      }
    }
    const text = cleanText(parts.join(''));
    if (!text) continue;

    const start = Math.max(0, startMs) / 1000;
    const duration = durMs > 0 ? durMs / 1000 : 1.5;
    cues.push({ start, end: start + duration, text });
  }
  return cues;
}

/** Parse srv1/srv2/srv3 XML timedtext (`<text start dur>` or `<p t d>`). */
export function parseTimedtextXml(xml: string): RawCue[] {
  const cues: RawCue[] = [];

  const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
  let match: RegExpExecArray | null = textRe.exec(xml);
  if (match) {
    while (match !== null) {
      const attrs = match[1] ?? '';
      const start = readNumberAttr(attrs, 'start');
      const dur = readNumberAttr(attrs, 'dur');
      if (start != null) {
        const text = cleanText(match[2] ?? '');
        if (text) {
          cues.push({
            start: Math.max(0, start),
            end: Math.max(0, start) + (dur != null && dur > 0 ? dur : 2),
            text,
          });
        }
      }
      match = textRe.exec(xml);
    }
    return cues;
  }

  // srv3: <p t="1230" d="4560" ...><s>word</s> ...</p> (times in ms)
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  let pMatch: RegExpExecArray | null = pRe.exec(xml);
  while (pMatch !== null) {
    const attrs = pMatch[1] ?? '';
    const t = readNumberAttr(attrs, 't');
    const d = readNumberAttr(attrs, 'd');
    if (t != null) {
      const text = cleanText(pMatch[2] ?? '');
      if (text) {
        const start = Math.max(0, t) / 1000;
        const duration = d != null && d > 0 ? d / 1000 : 2;
        cues.push({ start, end: start + duration, text });
      }
    }
    pMatch = pRe.exec(xml);
  }
  return cues;
}

function parseTimestamp(value: string): number {
  const parts = value.replace(',', '.').split(':');
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + Number(part);
  return Number.isFinite(seconds) ? seconds : 0;
}

/** Minimal WebVTT parser (good enough for YouTube fmt=vtt captures). */
export function parseVtt(vtt: string): RawCue[] {
  const cues: RawCue[] = [];
  const lines = vtt.replace(/\r\n?/g, '\n').split('\n');
  const timingRe =
    /^((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}[.,]\d{3})/;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!.trim();
    const timing = line.match(timingRe);
    if (!timing) {
      i += 1;
      continue;
    }
    const start = parseTimestamp(timing[1]!);
    const end = parseTimestamp(timing[2]!);
    i += 1;
    const textLines: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== '') {
      textLines.push(lines[i]!.trim());
      i += 1;
    }
    const text = cleanText(textLines.join(' '));
    if (text) cues.push({ start, end: Math.max(end, start + 0.2), text });
  }
  return cues;
}

/** Auto-detect json3 / XML / WebVTT and parse into cues. */
export function parseCaptionPayload(raw: string | object): RawCue[] {
  if (typeof raw !== 'string') return parseJson3(raw);
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseJson3(trimmed);
  }
  if (trimmed.includes('-->')) return parseVtt(trimmed);
  if (trimmed.includes('<text') || trimmed.includes('<p ') || trimmed.startsWith('<')) {
    return parseTimedtextXml(trimmed);
  }
  return parseJson3(trimmed);
}
