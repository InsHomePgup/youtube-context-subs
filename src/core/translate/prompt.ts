import { CONTEXT_LIMITS, PROMPT_VERSION } from '@/shared/constants';
import { promptLanguageName } from '@/shared/lang';
import type { TranslateContext, TranslateItem } from '@/shared/types';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ParsedTranslation {
  items: TranslateItem[];
  missing: number[];
}

export class PromptParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PromptParseError';
  }
}

export function buildSystemPrompt(targetLang: string): string {
  const lang = promptLanguageName(targetLang);
  return [
    'You are a professional subtitle translator for YouTube videos.',
    `Translate every item in the user's JSON payload into ${lang}.`,
    'Rules:',
    '1. Keep translations natural, colloquial and concise — they are shown as on-screen subtitles.',
    '2. Use the provided context: video title/description, glossary, previous translated lines and look-ahead lines. Keep names, terminology, tone and pronouns consistent across lines.',
    '3. Do not add information that is not in the source. Preserve numbers, units, code and symbols accurately.',
    '4. Keep proper nouns, brand names and product names in their original form unless the glossary gives a translation.',
    '5. Only translate the `text` field of each object in `items`. Never translate ids, metadata, context or the glossary itself.',
    '6. Reply with a single JSON array only, with the same ids in the same order: [{"id": 0, "text": "..."}]. No explanations, no Markdown fences, no extra text.',
    `(prompt_version=${PROMPT_VERSION})`,
  ].join('\n');
}

export function buildUserPayload(req: TranslateContext & { items: TranslateItem[] }): Record<string, unknown> {
  const context: Record<string, unknown> = {};

  if (req.sourceLang) context.sourceLanguage = req.sourceLang;

  if (req.video) {
    const video: Record<string, string> = {};
    if (req.video.title) video.title = req.video.title.slice(0, 300);
    if (req.video.channel) video.channel = req.video.channel.slice(0, 150);
    if (req.video.description) {
      video.description = req.video.description
        .replace(/\s+/g, ' ')
        .slice(0, CONTEXT_LIMITS.descChars);
    }
    if (Object.keys(video).length > 0) context.video = video;
  }

  if (req.glossary) {
    const entries = Object.entries(req.glossary)
      .filter(([k, v]) => k.trim() && v.trim())
      .slice(0, 100);
    if (entries.length > 0) {
      const glossary: Record<string, string> = {};
      let budget = CONTEXT_LIMITS.glossaryChars;
      for (const [k, v] of entries) {
        if (budget <= 0) break;
        glossary[k] = v;
        budget -= k.length + v.length;
      }
      context.glossary = glossary;
    }
  }

  if (req.previous && req.previous.length > 0) {
    context.previous = req.previous.slice(-CONTEXT_LIMITS.maxPreviousPairs).map((p) => {
      const row: Record<string, string> = { source: p.src };
      if (p.tgt) row.translation = p.tgt;
      return row;
    });
  }

  if (req.next && req.next.length > 0) {
    context.next = req.next.slice(0, CONTEXT_LIMITS.maxLookahead);
  }

  return {
    instruction:
      'Translate `items` using `context` for consistency. Return only the JSON array of {"id","text"}.',
    context,
    items: req.items,
  };
}

export function buildMessages(req: TranslateContext & { items: TranslateItem[] }): ChatMessage[] {
  return [
    { role: 'system', content: buildSystemPrompt(req.targetLang) },
    {
      role: 'user',
      content: `Subtitle translation request:\n${JSON.stringify(buildUserPayload(req))}`,
    },
  ];
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function extractRows(text: string): Record<string, unknown>[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const unFenced = fence ? fence[1]!.trim() : trimmed;

  const candidates: unknown[] = [];
  const direct = tryParseJson(trimmed);
  if (direct !== undefined) candidates.push(direct);
  if (unFenced !== trimmed) {
    const parsed = tryParseJson(unFenced);
    if (parsed !== undefined) candidates.push(parsed);
  }

  if (candidates.length === 0) {
    for (const [open, close] of [
      ['[', ']'],
      ['{', '}'],
    ] as const) {
      const start = unFenced.indexOf(open);
      const end = unFenced.lastIndexOf(close);
      if (start !== -1 && end > start) {
        const parsed = tryParseJson(unFenced.slice(start, end + 1));
        if (parsed !== undefined) candidates.push(parsed);
      }
    }
  }

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      return candidate.filter(
        (r): r is Record<string, unknown> => !!r && typeof r === 'object' && !Array.isArray(r),
      );
    }
    if (candidate && typeof candidate === 'object') {
      const obj = candidate as Record<string, unknown>;
      for (const key of ['items', 'translations', 'results', 'data']) {
        const nested = obj[key];
        if (Array.isArray(nested)) {
          return nested.filter(
            (r): r is Record<string, unknown> =>
              !!r && typeof r === 'object' && !Array.isArray(r),
          );
        }
      }
      if ('id' in obj) return [obj];
      // { "0": "translated", "1": "translated" } mapping
      const mapped: Record<string, unknown>[] = [];
      for (const [k, v] of Object.entries(obj)) {
        if (/^\d+$/.test(k) && typeof v === 'string') mapped.push({ id: k, text: v });
      }
      if (mapped.length > 0) return mapped;
    }
  }
  return [];
}

function pickText(row: Record<string, unknown>): string {
  for (const key of ['text', 'translation', 'translated', 'target']) {
    const value = row[key];
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return '';
}

/**
 * Parse a model reply into id→text entries.
 * Returns entries for the expected ids in order plus the list of missing ids.
 * Throws PromptParseError when no usable JSON payload can be extracted.
 */
export function parseTranslationArray(content: string, expectedIds: number[]): ParsedTranslation {
  const rows = extractRows(content);
  if (rows.length === 0) {
    throw new PromptParseError('model output does not contain a JSON array of translations');
  }

  const found = new Map<number, string>();
  for (const row of rows) {
    const rawId = row.id ?? row.sentence_id ?? row.index;
    const id = typeof rawId === 'number' ? rawId : Number(rawId);
    if (!Number.isFinite(id)) continue;
    const text = pickText(row);
    if (!text) continue;
    found.set(id, text);
  }

  const items: TranslateItem[] = [];
  const missing: number[] = [];
  for (const id of expectedIds) {
    const text = found.get(id);
    if (text === undefined) missing.push(id);
    else items.push({ id, text });
  }

  if (items.length === 0 && expectedIds.length > 0) {
    throw new PromptParseError('model output has no matching ids');
  }

  return { items, missing };
}
