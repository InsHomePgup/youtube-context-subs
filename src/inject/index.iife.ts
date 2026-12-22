/**
 * Runs in YouTube's MAIN world at document_start.
 * - Intercepts /api/timedtext responses so the isolated content script can
 *   read caption tracks without dealing with YouTube's PO-token requirements.
 * - Exposes read-only player state and caption-track activation commands.
 *
 * Self-contained on purpose: no imports, no secrets, no DOM writes.
 */
(() => {
  const SOURCE = 'ytcs';
  const BRIDGE = {
    ready: 'INJECT_READY',
    timedtext: 'TIMEDTEXT_CAPTURE',
    command: 'COMMAND',
    commandResult: 'COMMAND_RESULT',
  } as const;

  interface NormalizedTrack {
    baseUrl: string;
    languageCode: string;
    kind: string;
    name: string;
    vssId?: string;
    isTranslated: boolean;
  }

  interface Capture {
    url: string;
    body: string;
    at: number;
  }

  interface PlayerLike {
    getVideoData?: () => unknown;
    getPlayerResponse?: () => unknown;
    getOption?: (module: string, option: string) => unknown;
    setOption?: (module: string, option: string, value: unknown) => void;
    getCurrentTime?: () => number;
    getDuration?: () => number;
    getAdState?: () => number;
    isAtLiveHead?: () => boolean;
    toggleSubtitles?: () => void;
  }

  const MAX_CAPTURES = 6;
  const MAX_BODY_CHARS = 5_000_000;
  const captures: Capture[] = [];
  const xhrUrls = new WeakMap<XMLHttpRequest, string>();

  function emit(type: string, payload?: unknown, requestId?: string): void {
    window.postMessage({ source: SOURCE, type, payload, requestId }, location.origin);
  }

  function isTimedtextUrl(url: string): boolean {
    return /\/api\/timedtext/i.test(url) || /[?&]fmt=json3/i.test(url);
  }

  function remember(url: string, body: string): void {
    if (!body || body.length < 2 || body.length > MAX_BODY_CHARS) return;
    captures.unshift({ url, body, at: Date.now() });
    if (captures.length > MAX_CAPTURES) captures.pop();
    emit(BRIDGE.timedtext, { url, body, at: Date.now() });
  }

  // ---- timedtext interception (XHR + fetch) ----
  const rawOpen = XMLHttpRequest.prototype.open as (...args: unknown[]) => unknown;
  (XMLHttpRequest.prototype as { open: (...args: unknown[]) => unknown }).open = function (
    this: XMLHttpRequest,
    ...args: unknown[]
  ) {
    const urlArg = args[1];
    const urlStr =
      typeof urlArg === 'string' ? urlArg : urlArg instanceof URL ? urlArg.href : '';
    if (urlStr) xhrUrls.set(this, urlStr);
    if (isTimedtextUrl(urlStr)) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') {
            const body = this.responseText;
            if (body) remember(urlStr, body);
          } else if (this.responseType === 'json' && this.response) {
            remember(urlStr, JSON.stringify(this.response));
          }
        } catch {
          /* ignore opaque response errors */
        }
      });
    }
    return rawOpen.apply(this, args);
  };

  const rawFetch = window.fetch.bind(window);
  window.fetch = async function (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const response = await rawFetch(input, init);
    try {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      if (isTimedtextUrl(url)) {
        const clone = response.clone();
        clone
          .text()
          .then((body) => {
            if (body) remember(url, body);
          })
          .catch(() => {});
      }
    } catch {
      /* never break page fetches */
    }
    return response;
  };

  // ---- player helpers ----
  function getPlayer(): PlayerLike | null {
    const el =
      document.getElementById('movie_player') ??
      document.querySelector('.html5-video-player');
    return (el as unknown as PlayerLike) ?? null;
  }

  function videoData(): Record<string, unknown> {
    try {
      const data = getPlayer()?.getVideoData?.();
      return data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  function playerResponse(): Record<string, unknown> | null {
    try {
      const pr = getPlayer()?.getPlayerResponse?.();
      return pr && typeof pr === 'object' ? (pr as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  function captionListFromResponse(pr: unknown): {
    tracks: unknown[];
    defaultCaptionLanguage?: string;
  } {
    if (!pr || typeof pr !== 'object' || !('captions' in pr)) return { tracks: [] };
    const captions = pr.captions;
    if (!captions || typeof captions !== 'object' || !('playerCaptionsTracklistRenderer' in captions)) {
      return { tracks: [] };
    }
    const renderer = captions.playerCaptionsTracklistRenderer;
    if (!renderer || typeof renderer !== 'object') return { tracks: [] };
    const tracks =
      'captionTracks' in renderer && Array.isArray(renderer.captionTracks)
        ? renderer.captionTracks
        : [];

    let defaultCaptionLanguage: string | undefined;
    if (
      'audioTracks' in renderer &&
      Array.isArray(renderer.audioTracks) &&
      renderer.audioTracks.length > 0
    ) {
      const audioIndex =
        'defaultAudioTrackIndex' in renderer && typeof renderer.defaultAudioTrackIndex === 'number'
          ? renderer.defaultAudioTrackIndex
          : 0;
      const audioTrack: unknown = renderer.audioTracks[audioIndex] ?? renderer.audioTracks[0];
      if (audioTrack && typeof audioTrack === 'object' && 'defaultCaptionTrackIndex' in audioTrack) {
        const idx = audioTrack.defaultCaptionTrackIndex;
        if (typeof idx === 'number' && tracks[idx] && typeof tracks[idx] === 'object') {
          const track = tracks[idx] as Record<string, unknown>;
          if (typeof track.languageCode === 'string') defaultCaptionLanguage = track.languageCode;
        }
      }
    }

    return { tracks, defaultCaptionLanguage };
  }

  function normalizeTrack(raw: unknown): NormalizedTrack | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const baseUrl = typeof r.baseUrl === 'string' ? r.baseUrl : '';

    let urlLang = '';
    let urlKind = '';
    let urlTlang = false;
    if (baseUrl) {
      try {
        const u = new URL(baseUrl, location.origin);
        urlLang = u.searchParams.get('lang') ?? '';
        urlKind = u.searchParams.get('kind') ?? '';
        urlTlang = u.searchParams.has('tlang');
      } catch {
        /* ignore */
      }
    }

    const nameObj = r.name;
    let name = '';
    if (typeof nameObj === 'string') name = nameObj;
    else if (nameObj && typeof nameObj === 'object') {
      if ('simpleText' in nameObj && typeof nameObj.simpleText === 'string') {
        name = nameObj.simpleText;
      } else if ('runs' in nameObj && Array.isArray(nameObj.runs)) {
        name = nameObj.runs
          .map((run: unknown) =>
            run && typeof run === 'object' && 'text' in run && typeof run.text === 'string'
              ? run.text
              : '',
          )
          .join('');
      }
    }

    const languageCode =
      typeof r.languageCode === 'string' && r.languageCode ? r.languageCode : urlLang;
    const kind = typeof r.kind === 'string' && r.kind ? r.kind : urlKind;

    return {
      baseUrl,
      languageCode,
      kind,
      name: name || languageCode || 'unknown',
      vssId: typeof r.vssId === 'string' ? r.vssId : undefined,
      isTranslated: urlTlang || Boolean(r.translationLanguage),
    };
  }

  function extractTracks(): {
    tracks: NormalizedTrack[];
    defaultCaptionLanguage?: string;
  } {
    const player = getPlayer();

    const pr = playerResponse();
    const fromPr = captionListFromResponse(pr);
    if (fromPr.tracks.length > 0) {
      return {
        tracks: fromPr.tracks
          .map((t) => normalizeTrack(t))
          .filter((t): t is NormalizedTrack => t !== null),
        defaultCaptionLanguage: fromPr.defaultCaptionLanguage,
      };
    }

    try {
      const list = player?.getOption?.('captions', 'tracklist');
      if (Array.isArray(list) && list.length > 0) {
        return {
          tracks: list
            .map((t) => normalizeTrack(t))
            .filter((t): t is NormalizedTrack => t !== null),
        };
      }
    } catch {
      /* ignore */
    }

    try {
      const initial = Reflect.get(window, 'ytInitialPlayerResponse');
      const fromInitial = captionListFromResponse(initial);
      if (fromInitial.tracks.length > 0) {
        return {
          tracks: fromInitial.tracks
            .map((t) => normalizeTrack(t))
            .filter((t): t is NormalizedTrack => t !== null),
          defaultCaptionLanguage: fromInitial.defaultCaptionLanguage,
        };
      }
    } catch {
      /* ignore */
    }

    return { tracks: [] };
  }

  function pageKind(): 'watch' | 'shorts' | 'live' | 'other' {
    const path = location.pathname;
    if (path.startsWith('/shorts/')) return 'shorts';
    if (path === '/watch') {
      const data = videoData();
      if (data.isLive === true) return 'live';
      if (document.querySelector('.ytp-live')) return 'live';
      try {
        if (getPlayer()?.isAtLiveHead?.()) return 'live';
      } catch {
        /* ignore */
      }
      return 'watch';
    }
    return 'other';
  }

  function extractVideoId(): string | undefined {
    const data = videoData();
    if (typeof data.video_id === 'string' && data.video_id) return data.video_id;
    try {
      const u = new URL(location.href);
      if (u.pathname.startsWith('/shorts/')) return u.pathname.split('/')[2];
      if (u.pathname === '/watch') return u.searchParams.get('v') ?? undefined;
    } catch {
      /* ignore */
    }
    return undefined;
  }

  function extractDescription(): string {
    const pr = playerResponse();
    if (pr && 'videoDetails' in pr && pr.videoDetails && typeof pr.videoDetails === 'object') {
      if ('shortDescription' in pr.videoDetails && typeof pr.videoDetails.shortDescription === 'string') {
        return pr.videoDetails.shortDescription;
      }
    }
    const meta = document.querySelector('meta[name="description"]');
    return meta instanceof HTMLMetaElement ? meta.content : '';
  }

  function getState(): Record<string, unknown> {
    const player = getPlayer();
    const data = videoData();
    const { tracks, defaultCaptionLanguage } = extractTracks();

    let currentTime = 0;
    let duration: number | undefined;
    try {
      currentTime = player?.getCurrentTime?.() ?? 0;
    } catch {
      /* ignore */
    }
    try {
      const d = player?.getDuration?.();
      if (typeof d === 'number' && Number.isFinite(d) && d > 0) duration = d;
    } catch {
      /* ignore */
    }

    let isAd = !!document.querySelector('.ad-showing');
    try {
      if (typeof player?.getAdState === 'function' && player.getAdState() > 0) isAd = true;
    } catch {
      /* ignore */
    }
    if (duration === undefined) {
      const video = document.querySelector('video');
      if (video instanceof HTMLVideoElement && Number.isFinite(video.duration)) {
        duration = video.duration;
      }
    }

    return {
      videoId: extractVideoId(),
      pageKind: pageKind(),
      title: typeof data.title === 'string' ? data.title : '',
      channel: typeof data.author === 'string' ? data.author : '',
      description: extractDescription(),
      defaultCaptionLanguage,
      currentTime,
      duration,
      isAd,
      tracks,
    };
  }

  function findTrack(
    languageCode: unknown,
    kind: unknown,
  ): NormalizedTrack | undefined {
    const { tracks } = extractTracks();
    const lang = typeof languageCode === 'string' ? languageCode.toLowerCase() : '';
    const wantedKind = typeof kind === 'string' ? kind.toLowerCase() : '';
    return tracks.find(
      (t) =>
        !t.isTranslated &&
        (!lang || t.languageCode.toLowerCase() === lang) &&
        (t.kind || '').toLowerCase() === wantedKind,
    );
  }

  function enableCaptions(languageCode: unknown, kind: unknown): boolean {
    const player = getPlayer();
    if (!player?.setOption) return false;
    const track = findTrack(languageCode, kind);
    if (!track) return false;
    try {
      // Toggle off then on to force the player to reload the timedtext track
      // when captions were already enabled before the extension was loaded.
      player.setOption('captions', 'track', {});
      window.setTimeout(() => {
        try {
          player.setOption?.('captions', 'track', {
            languageCode: track.languageCode,
            kind: track.kind || undefined,
          });
        } catch {
          /* ignore */
        }
      }, 150);
      return true;
    } catch {
      return false;
    }
  }

  function hideCaptions(): void {
    try {
      getPlayer()?.setOption?.('captions', 'track', {});
    } catch {
      /* ignore */
    }
  }

  function handleCommand(payload: Record<string, unknown>): unknown {
    const action = typeof payload.action === 'string' ? payload.action : '';
    switch (action) {
      case 'GET_STATE':
        return getState();
      case 'GET_CAPTURES':
        return { captures: captures.map((c) => ({ ...c })) };
      case 'ENABLE_CAPTIONS':
        return { ok: enableCaptions(payload.languageCode, payload.kind) };
      case 'HIDE_CAPTIONS':
        hideCaptions();
        return { ok: true };
      default:
        return { ok: false, error: 'unknown_action' };
    }
  }

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    if (event.origin !== location.origin) return;
    const data: unknown = event.data;
    if (!data || typeof data !== 'object') return;
    if (!('source' in data) || data.source !== SOURCE || !('type' in data)) return;

    if (data.type === 'CONTENT_READY') {
      emit(BRIDGE.ready, { href: location.href });
      return;
    }
    if (data.type === BRIDGE.command) {
      const payload =
        'payload' in data && data.payload && typeof data.payload === 'object'
          ? (data.payload as Record<string, unknown>)
          : {};
      const requestId =
        'requestId' in data && typeof data.requestId === 'string' ? data.requestId : undefined;
      emit(BRIDGE.commandResult, handleCommand(payload), requestId);
    }
  });

  emit(BRIDGE.ready, { href: location.href });
})();
