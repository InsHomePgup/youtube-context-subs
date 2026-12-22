import { normalizeTrackFromPlayer } from '@/core/captions/tracks';
import { TRANSLATE_ERROR_CODES } from '@/shared/constants';
import { toRecord } from '@/shared/guards';
import type {
  CaptionTrackInfo,
  PageKind,
  PlayerInfo,
  TranslateErrorCode,
  TranslateItem,
  TranslateResponse,
} from '@/shared/types';

function isTranslateErrorCode(value: unknown): value is TranslateErrorCode {
  return (
    typeof value === 'string' &&
    (TRANSLATE_ERROR_CODES as readonly string[]).includes(value)
  );
}

/** Validate a background TRANSLATE_BATCH response at the message boundary. */
export function parseTranslateResponse(raw: unknown): TranslateResponse {
  const r = toRecord(raw);
  if (!r) return { ok: false, errorCode: 'other', error: '翻译服务无响应' };
  if (r.ok === true && Array.isArray(r.items)) {
    const items: TranslateItem[] = [];
    for (const entry of r.items) {
      const item = toRecord(entry);
      if (!item) continue;
      if (
        typeof item.id === 'number' &&
        typeof item.text === 'string' &&
        item.text !== ''
      ) {
        items.push({ id: item.id, text: item.text });
      }
    }
    return { ok: true, items, cached: r.cached === true };
  }
  return {
    ok: false,
    errorCode: isTranslateErrorCode(r.errorCode) ? r.errorCode : 'other',
    error: typeof r.error === 'string' ? r.error : '翻译失败',
  };
}

/** Validate the MAIN-world GET_STATE response and normalize caption tracks. */
export function toPlayerInfo(raw: unknown): PlayerInfo | null {
  const r = toRecord(raw);
  if (!r) return null;
  const pageKind: PageKind =
    r.pageKind === 'watch' || r.pageKind === 'shorts' || r.pageKind === 'live'
      ? r.pageKind
      : 'other';

  const tracks: CaptionTrackInfo[] = [];
  if (Array.isArray(r.tracks)) {
    for (const entry of r.tracks) {
      const rec = toRecord(entry);
      if (!rec) continue;
      const track = normalizeTrackFromPlayer(rec);
      if (track.languageCode) tracks.push(track);
    }
  }

  return {
    videoId: typeof r.videoId === 'string' ? r.videoId : undefined,
    pageKind,
    title: typeof r.title === 'string' ? r.title : undefined,
    channel: typeof r.channel === 'string' ? r.channel : undefined,
    description: typeof r.description === 'string' ? r.description : undefined,
    defaultCaptionLanguage:
      typeof r.defaultCaptionLanguage === 'string' ? r.defaultCaptionLanguage : undefined,
    currentTime: typeof r.currentTime === 'number' ? r.currentTime : 0,
    duration: typeof r.duration === 'number' ? r.duration : undefined,
    isAd: r.isAd === true,
    tracks,
  };
}

export interface ContentMessage extends Record<string, unknown> {
  type: string;
}

export function isContentMessage(value: unknown): value is ContentMessage {
  const r = toRecord(value);
  return !!r && r.target === 'content' && typeof r.type === 'string';
}
