import { transcribeAudio, TranslateError } from '@/core/translate/client';
import { ASR_CHUNK_MS, ASR_SILENCE_PEAK, TRANSCRIBE_TIMEOUT_MS } from '@/shared/constants';
import { toRecord } from '@/shared/guards';
import { MSG } from '@/shared/messages';
import type { ApiConfig, AsrProtocol } from '@/shared/types';

interface OffscreenSession {
  tabId: number;
  sessionId: string;
  stream: MediaStream;
  ctx: AudioContext;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  meterTimer: number;
  recorder: MediaRecorder | null;
  chunkTimer: number;
  active: boolean;
  index: number;
  peak: number;
  mimeType: string;
  config: ApiConfig;
  protocol: AsrProtocol;
  language: string;
  promptTail: string;
  chunkMs: number;
}

let session: OffscreenSession | null = null;

function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
    'audio/mp4',
  ];
  for (const type of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(type)) return type;
    } catch {
      /* ignore */
    }
  }
  return '';
}

function fileExtension(mime: string): string {
  if (mime.includes('ogg')) return 'chunk.ogg';
  if (mime.includes('mp4')) return 'chunk.m4a';
  return 'chunk.webm';
}

function notifyBackground(payload: Record<string, unknown>): void {
  chrome.runtime
    .sendMessage({ target: 'background', ...payload })
    .catch(() => {});
}

async function stopSession(reason?: string): Promise<void> {
  const s = session;
  session = null;
  if (!s) return;
  s.active = false;
  window.clearTimeout(s.chunkTimer);
  window.clearInterval(s.meterTimer);
  try {
    if (s.recorder && s.recorder.state !== 'inactive') s.recorder.stop();
  } catch {
    /* ignore */
  }
  for (const track of s.stream.getTracks()) {
    try {
      track.stop();
    } catch {
      /* ignore */
    }
  }
  try {
    await s.ctx.close();
  } catch {
    /* ignore */
  }
  if (reason) {
    notifyBackground({
      type: MSG.asrOffscreenStopped,
      tabId: s.tabId,
      sessionId: s.sessionId,
      error: reason,
    });
  }
}

async function processChunk(
  s: OffscreenSession,
  blob: Blob,
  index: number,
  startWall: number,
  endWall: number,
): Promise<void> {
  if (blob.size < 400) return;
  try {
    const text = await transcribeAudio(s.config, blob, {
      protocol: s.protocol,
      language: s.language || undefined,
      prompt: s.promptTail || undefined,
      filename: fileExtension(s.mimeType),
      timeoutMs: TRANSCRIBE_TIMEOUT_MS,
    });
    if (!text) return;
    if (session !== s) return;
    s.promptTail = `${s.promptTail} ${text}`.trim().slice(-400);
    notifyBackground({
      type: MSG.asrChunk,
      tabId: s.tabId,
      sessionId: s.sessionId,
      index,
      text,
      startWall,
      endWall,
    });
  } catch (err) {
    if (session !== s) return;
    const message = err instanceof Error ? err.message : String(err);
    notifyBackground({
      type: MSG.asrError,
      tabId: s.tabId,
      sessionId: s.sessionId,
      message,
    });
    const code = err instanceof TranslateError ? err.code : 'other';
    if (
      code === 'auth' ||
      code === 'quota' ||
      code === 'missing_config' ||
      code === 'permission' ||
      code === 'not_found'
    ) {
      await stopSession(message);
    }
  }
}

function beginChunk(s: OffscreenSession): void {
  if (!s.active) return;
  const mimeType = pickMimeType();
  let recorder: MediaRecorder;
  try {
    recorder = mimeType
      ? new MediaRecorder(s.stream, { mimeType })
      : new MediaRecorder(s.stream);
  } catch (err) {
    void stopSession(`无法创建录音器：${err instanceof Error ? err.message : String(err)}`);
    return;
  }

  s.recorder = recorder;
  s.mimeType = recorder.mimeType || mimeType || 'audio/webm';
  s.peak = 0;
  const chunks: Blob[] = [];
  const startWall = Date.now();

  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) chunks.push(event.data);
  };
  recorder.onerror = () => {
    if (session === s) {
      notifyBackground({
        type: MSG.asrError,
        tabId: s.tabId,
        sessionId: s.sessionId,
        message: '录音器出错',
      });
    }
  };
  recorder.onstop = () => {
    const endWall = Date.now();
    const peak = s.peak;
    const recordingActive = session === s;
    if (recordingActive && chunks.length > 0 && endWall - startWall >= 1500) {
      // If the AudioContext could not run, the peak meter reads silence:
      // fall back to sending the chunk so recognition still works.
      const meterWorking = s.ctx.state === 'running';
      if (!meterWorking || peak >= ASR_SILENCE_PEAK) {
        const blob = new Blob(chunks, { type: s.mimeType });
        const index = s.index++;
        void processChunk(s, blob, index, startWall, endWall);
      }
    }
    if (s.active && session === s) beginChunk(s);
  };

  s.chunkTimer = window.setTimeout(() => {
    try {
      if (recorder.state !== 'inactive') recorder.stop();
    } catch {
      /* ignore */
    }
  }, s.chunkMs);

  try {
    recorder.start();
  } catch (err) {
    void stopSession(`无法开始录音：${err instanceof Error ? err.message : String(err)}`);
  }
}

async function handleStart(raw: Record<string, unknown>): Promise<Record<string, unknown>> {
  const streamId = typeof raw.streamId === 'string' ? raw.streamId : '';
  const tabId = typeof raw.tabId === 'number' ? raw.tabId : -1;
  const sessionId = typeof raw.sessionId === 'string' ? raw.sessionId : '';
  const configRaw = toRecord(raw.config);
  const protocol: AsrProtocol =
    raw.protocol === 'dashscope-chat' ? 'dashscope-chat' : 'openai-transcriptions';
  const language = typeof raw.language === 'string' ? raw.language.trim() : '';
  const chunkMs =
    typeof raw.chunkMs === 'number' && raw.chunkMs >= 3000 ? raw.chunkMs : ASR_CHUNK_MS;

  if (!streamId || tabId < 0 || !sessionId || !configRaw) {
    return { ok: false, error: '缺少启动参数' };
  }
  const config: ApiConfig = {
    baseUrl: typeof configRaw.baseUrl === 'string' ? configRaw.baseUrl : '',
    apiKey: typeof configRaw.apiKey === 'string' ? configRaw.apiKey : '',
    model: typeof configRaw.model === 'string' ? configRaw.model : '',
  };

  if (session) await stopSession();

  const constraints = {
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  } as unknown as MediaStreamConstraints;

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch (err) {
    return { ok: false, error: `无法捕获标签页音频：${err instanceof Error ? err.message : String(err)}` };
  }

  let ctx: AudioContext;
  try {
    ctx = new AudioContext();
  } catch (err) {
    for (const track of stream.getTracks()) track.stop();
    return { ok: false, error: `无法创建音频上下文：${err instanceof Error ? err.message : String(err)}` };
  }

  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  // tabCapture silences the tab locally; route the captured audio back out.
  source.connect(ctx.destination);
  try {
    await ctx.resume();
  } catch {
    /* ignore */
  }

  const s: OffscreenSession = {
    tabId,
    sessionId,
    stream,
    ctx,
    source,
    analyser,
    meterTimer: 0,
    recorder: null,
    chunkTimer: 0,
    active: true,
    index: 0,
    peak: 0,
    mimeType: 'audio/webm',
    config,
    protocol,
    language,
    promptTail: '',
    chunkMs,
  };
  session = s;

  const buffer = new Float32Array(analyser.fftSize);
  s.meterTimer = window.setInterval(() => {
    if (session !== s) return;
    try {
      analyser.getFloatTimeDomainData(buffer);
      let peak = 0;
      for (let i = 0; i < buffer.length; i++) {
        const value = Math.abs(buffer[i]!);
        if (value > peak) peak = value;
      }
      if (peak > s.peak) s.peak = peak;
    } catch {
      /* ignore */
    }
  }, 250);

  beginChunk(s);
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  const r = toRecord(message);
  if (!r || r.target !== 'offscreen') return undefined;
  const type = typeof r.type === 'string' ? r.type : '';
  if (type === MSG.asrOffscreenStart) {
    handleStart(r)
      .then(sendResponse)
      .catch((err: unknown) => {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      });
    return true;
  }
  if (type === MSG.asrOffscreenStop) {
    stopSession()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: true }));
    return true;
  }
  sendResponse({ ok: false, error: 'unknown_offscreen_message' });
  return false;
});
