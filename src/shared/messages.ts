export const MSG = {
  // content ↔ background
  translateBatch: 'TRANSLATE_BATCH',
  testApi: 'TEST_API',
  clearCache: 'CLEAR_CACHE',

  // ASR
  asrStart: 'ASR_START',
  asrStop: 'ASR_STOP',
  asrStatus: 'ASR_STATUS',
  asrChunk: 'ASR_CHUNK',
  asrError: 'ASR_ERROR',
  asrState: 'ASR_STATE',
  asrOffscreenStart: 'ASR_OFFSCREEN_START',
  asrOffscreenStop: 'ASR_OFFSCREEN_STOP',
  asrOffscreenStopped: 'ASR_OFFSCREEN_STOPPED',

  // popup → content
  contentGetState: 'GET_STATE',
  contentRetry: 'RETRY',
  contentPrefetchAll: 'PREFETCH_ALL',
  contentReload: 'RELOAD',
} as const;

export type MessageTarget = 'background' | 'offscreen' | 'content' | 'popup';

export const BRIDGE_ACTIONS = {
  getState: 'GET_STATE',
  getCaptures: 'GET_CAPTURES',
  enableCaptions: 'ENABLE_CAPTIONS',
  hideCaptions: 'HIDE_CAPTIONS',
} as const;

export const BRIDGE_TYPES = {
  ready: 'INJECT_READY',
  timedtext: 'TIMEDTEXT_CAPTURE',
  command: 'COMMAND',
  commandResult: 'COMMAND_RESULT',
} as const;
