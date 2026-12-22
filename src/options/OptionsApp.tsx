import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ReactElement,
} from 'react';
import {
  collectPermissionOrigins,
  loadSettings,
  mergePartialSettings,
  mergeSettings,
  saveSettings,
} from '@/core/storage/settings';
import { apiOriginPattern } from '@/core/translate/url';
import { toRecord } from '@/shared/guards';
import { MSG } from '@/shared/messages';
import { TARGET_LANGUAGES } from '@/shared/lang';
import type {
  ApiConfig,
  AsrProtocol,
  AsrSettings,
  BatchSettings,
  ContextSettings,
  DisplaySettings,
  ExtensionSettings,
} from '@/shared/types';

interface Preset {
  name: string;
  baseUrl: string;
  model: string;
}

const PRESETS: Preset[] = [
  { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
  {
    name: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-7B-Instruct',
  },
  { name: 'Ollama 本地', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' },
];

interface StatusLine {
  kind: 'ok' | 'warn' | 'error' | 'info';
  text: string;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function OptionsApp(): ReactElement {
  const [settings, setSettings] = useState<ExtensionSettings | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveStatus, setSaveStatus] = useState<StatusLine | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);
  const [showAsrKey, setShowAsrKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheStatus, setCacheStatus] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await loadSettings();
        if (cancelled) return;
        setSettings(loaded);
        setSavedSnapshot(JSON.stringify(loaded));
      } catch (err) {
        if (!cancelled) setSaveStatus({ kind: 'error', text: `读取设置失败：${errorMessage(err)}` });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const patchApi = useCallback((patch: Partial<ApiConfig>) => {
    setSettings((prev) => (prev ? { ...prev, api: { ...prev.api, ...patch } } : prev));
  }, []);
  const patchAsr = useCallback((patch: Partial<AsrSettings>) => {
    setSettings((prev) => (prev ? { ...prev, asr: { ...prev.asr, ...patch } } : prev));
  }, []);
  const patchDisplay = useCallback((patch: Partial<DisplaySettings>) => {
    setSettings((prev) => (prev ? { ...prev, display: { ...prev.display, ...patch } } : prev));
  }, []);
  const patchContext = useCallback((patch: Partial<ContextSettings>) => {
    setSettings((prev) => (prev ? { ...prev, context: { ...prev.context, ...patch } } : prev));
  }, []);
  const patchBatch = useCallback((patch: Partial<BatchSettings>) => {
    setSettings((prev) => (prev ? { ...prev, batch: { ...prev.batch, ...patch } } : prev));
  }, []);

  const handleSave = async (): Promise<void> => {
    if (!settings) return;
    setSaveBusy(true);
    setSaveStatus(null);
    try {
      const origins = collectPermissionOrigins(settings);
      let granted = true;
      if (origins.length > 0) {
        // First await stays inside the click gesture so Chrome shows the prompt.
        try {
          granted = await chrome.permissions.request({ origins });
        } catch {
          granted = false;
        }
      }
      await saveSettings(settings);
      const normalized = mergeSettings(settings);
      setSaveStatus(
        granted
          ? {
              kind: 'ok',
              text:
                origins.length > 0
                  ? `已保存，已授权访问：${origins.join('、')}`
                  : '已保存',
            }
          : {
              kind: 'warn',
              text: '设置已保存，但未授权访问 API 域名；翻译请求会失败。请重新保存并在浏览器弹窗中点击“允许”。',
            },
      );
      setSavedSnapshot(JSON.stringify(normalized));
    } catch (err) {
      setSaveStatus({ kind: 'error', text: `保存失败：${errorMessage(err)}` });
    } finally {
      setSaveBusy(false);
    }
  };

  const handleTest = async (): Promise<void> => {
    if (!settings) return;
    setTesting(true);
    setTestResult(null);
    try {
      const pattern = apiOriginPattern(settings.api.baseUrl);
      if (!pattern) {
        setTestResult({ ok: false, text: 'Base URL 无效（需要 http/https 地址）' });
        return;
      }
      let granted = false;
      try {
        granted = await chrome.permissions.request({ origins: [pattern] });
      } catch {
        granted = false;
      }
      if (!granted) {
        setTestResult({ ok: false, text: `未授权访问 ${pattern}` });
        return;
      }
      const raw: unknown = await chrome.runtime.sendMessage({
        target: 'background',
        type: MSG.testApi,
        api: settings.api,
      });
      const r = toRecord(raw);
      if (r && r.ok === true) {
        const reply = typeof r.reply === 'string' ? r.reply : 'OK';
        setTestResult({ ok: true, text: `连接成功，模型回复：${reply}` });
      } else {
        setTestResult({
          ok: false,
          text: r && typeof r.error === 'string' ? r.error : '测试失败',
        });
      }
    } catch (err) {
      setTestResult({ ok: false, text: `测试失败：${errorMessage(err)}` });
    } finally {
      setTesting(false);
    }
  };

  const handleClearAllCache = async (): Promise<void> => {
    setCacheBusy(true);
    setCacheStatus(null);
    try {
      const raw: unknown = await chrome.runtime.sendMessage({
        target: 'background',
        type: MSG.clearCache,
      });
      const r = toRecord(raw);
      const removed = r && typeof r.removed === 'number' ? r.removed : 0;
      setCacheStatus(`已清除全部翻译缓存（${removed} 条）`);
    } catch (err) {
      setCacheStatus(`清除缓存失败：${errorMessage(err)}`);
    } finally {
      setCacheBusy(false);
    }
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed: unknown = JSON.parse(await file.text());
      const record = toRecord(parsed);
      const patch = record && 'settings' in record ? record.settings : parsed;
      if (!toRecord(patch)) {
        setSaveStatus({
          kind: 'error',
          text: '导入失败：配置文件应为包含 settings 字段的 JSON 对象',
        });
        return;
      }
      setSettings((prev) => (prev ? mergePartialSettings(prev, patch) : prev));
      setSaveStatus({
        kind: 'warn',
        text: `已从 ${file.name} 导入配置（未填字段保持不变）；请点击「保存设置」并允许访问 API 域名后生效。`,
      });
    } catch (err) {
      setSaveStatus({ kind: 'error', text: `导入失败：${errorMessage(err)}` });
    }
  };

  const handleAsrProtocolChange = (protocol: AsrProtocol): void => {
    setSettings((prev) => {
      if (!prev) return prev;
      const currentModel = prev.asr.model.trim();
      let model = prev.asr.model;
      if (protocol === 'dashscope-chat' && (!currentModel || currentModel === 'whisper-1')) {
        model = 'qwen3-asr-flash';
      } else if (protocol === 'openai-transcriptions' && currentModel === 'qwen3-asr-flash') {
        model = 'whisper-1';
      }
      return { ...prev, asr: { ...prev.asr, protocol, model } };
    });
  };

  const handleExport = (): void => {
    const payload = mergeSettings(settings);
    const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'youtube-context-subs.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setSaveStatus({
      kind: 'info',
      text: '已导出配置 JSON（包含 API Key，请妥善保管，不要提交到公开仓库）。',
    });
  };

  if (!settings) {
    return (
      <div className="page">
        <div className="page-header">
          <div>
            <h1>YouTube 上下文翻译字幕 · 设置</h1>
            <p>{saveStatus ? saveStatus.text : '正在读取设置…'}</p>
          </div>
        </div>
      </div>
    );
  }

  const dirty = JSON.stringify(mergeSettings(settings)) !== savedSnapshot;
  const preview = settings.display;
  const previewBottom = Math.min(46, Math.max(4, preview.bottomPercent));

  return (
    <div className="page">
      <div className="page-header">
        <div className="logo" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none">
            <rect x="3" y="6" width="18" height="4" rx="2" fill="#fff" />
            <rect
              x="6"
              y="14"
              width="12"
              height="3.4"
              rx="1.7"
              fill="#fff"
              opacity="0.82"
            />
          </svg>
        </div>
        <div>
          <h1>YouTube 上下文翻译字幕 · 设置</h1>
          <p>
            所有配置与 API Key 只保存在本机浏览器的 <span className="code">chrome.storage.local</span>
            ；翻译请求直接发送到你填写的大模型接口，不经过任何第三方服务器。
          </p>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <h2>1. 翻译 API（OpenAI 兼容）</h2>
          <p className="hint">必须填写 Base URL 与模型；API Key 仅保存在本机。</p>
        </div>

        <div className="presets">
          <button
            type="button"
            className="btn"
            onClick={() => importInputRef.current?.click()}
          >
            导入配置 JSON
          </button>
          <button type="button" className="btn" onClick={handleExport}>
            导出配置 JSON
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(event) => void handleImportFile(event)}
          />
          <span className="hint" style={{ alignSelf: 'center' }}>
            支持部分字段（如 api.baseUrl / api.apiKey / api.model），导入后点「保存设置」。
          </span>
        </div>

        <div className="presets">
          {PRESETS.map((preset) => (
            <button
              key={preset.name}
              type="button"
              className="btn"
              onClick={() => patchApi({ baseUrl: preset.baseUrl, model: preset.model })}
            >
              {preset.name}
            </button>
          ))}
        </div>

        <div className="grid">
          <label className="field full">
            <span>API Base URL</span>
            <input
              type="url"
              placeholder="https://api.openai.com/v1"
              value={settings.api.baseUrl}
              onChange={(event) => patchApi({ baseUrl: event.target.value })}
              spellCheck={false}
              autoComplete="off"
            />
            <span className="hint">
              可填根路径（如 <span className="code">https://api.deepseek.com/v1</span>
              ）或完整接口地址（以 <span className="code">/chat/completions</span> 结尾）。
              只填域名时会自动补全。
            </span>
          </label>

          <label className="field">
            <span>API Key</span>
            <div className="inline-input">
              <input
                type={showApiKey ? 'text' : 'password'}
                placeholder="sk-..."
                value={settings.api.apiKey}
                onChange={(event) => patchApi({ apiKey: event.target.value })}
                spellCheck={false}
                autoComplete="off"
              />
              <button
                type="button"
                className="btn small"
                onClick={() => setShowApiKey((v) => !v)}
              >
                {showApiKey ? '隐藏' : '显示'}
              </button>
            </div>
          </label>

          <label className="field">
            <span>模型</span>
            <input
              type="text"
              placeholder="gpt-4o-mini / deepseek-chat / ..."
              value={settings.api.model}
              onChange={(event) => patchApi({ model: event.target.value })}
              spellCheck={false}
              autoComplete="off"
            />
          </label>

          <label className="field">
            <span>默认目标语言</span>
            <select
              value={settings.targetLang}
              onChange={(event) =>
                setSettings((prev) =>
                  prev ? { ...prev, targetLang: event.target.value } : prev,
                )
              }
            >
              {TARGET_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label}
                </option>
              ))}
            </select>
          </label>

          <div className="field" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn"
              disabled={testing}
              onClick={() => void handleTest()}
            >
              {testing ? '测试中…' : '测试连接'}
            </button>
            {testResult && (
              <span
                className={`test-result ${testResult.ok ? 'ok-text' : 'error-text'}`}
                role="status"
              >
                {testResult.text}
              </span>
            )}
          </div>
        </div>

        {settings.api.baseUrl.trim().toLowerCase().startsWith('http://') && (
          <div className="banner warn">
            当前使用明文 HTTP 接口（例如本地 Ollama）。仅建议在本机或可信内网使用，API Key
            可能以明文传输。
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-head">
          <h2>2. 语音识别（无字幕视频兜底）</h2>
          <p className="hint">支持 Whisper 兼容 /audio/transcriptions 与 DashScope Qwen-ASR。</p>
        </div>

        <div className="grid">
          <label className="field full">
            <span>接口协议</span>
            <select
              value={settings.asr.protocol}
              onChange={(event) =>
                handleAsrProtocolChange(
                  event.target.value === 'dashscope-chat'
                    ? 'dashscope-chat'
                    : 'openai-transcriptions',
                )
              }
            >
              <option value="openai-transcriptions">
                OpenAI 兼容 /audio/transcriptions（Whisper：whisper-1 等）
              </option>
              <option value="dashscope-chat">
                DashScope Qwen-ASR（/chat/completions + input_audio：qwen3-asr-flash）
              </option>
            </select>
            <span className="hint">
              阿里云百炼/DashScope 不提供 /audio/transcriptions；复用它时请选择 DashScope
              Qwen-ASR，模型填 qwen3-asr-flash。
            </span>
          </label>
        </div>

        <label className="switch-row">
          <input
            type="checkbox"
            checked={settings.asr.reuseTranslationApi}
            onChange={(event) => patchAsr({ reuseTranslationApi: event.target.checked })}
          />
          <span>
            复用翻译 API 的 Base URL 与 API Key
            <div className="hint">
              大多数 OpenAI 兼容网关同时提供 Whisper 转写；关闭后可单独填写。
            </div>
          </span>
        </label>

        {!settings.asr.reuseTranslationApi && (
          <div className="grid">
            <label className="field full">
              <span>ASR Base URL</span>
              <input
                type="url"
                placeholder="https://api.openai.com/v1"
                value={settings.asr.baseUrl}
                onChange={(event) => patchAsr({ baseUrl: event.target.value })}
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            <label className="field">
              <span>ASR API Key</span>
              <div className="inline-input">
                <input
                  type={showAsrKey ? 'text' : 'password'}
                  placeholder="sk-..."
                  value={settings.asr.apiKey}
                  onChange={(event) => patchAsr({ apiKey: event.target.value })}
                  spellCheck={false}
                  autoComplete="off"
                />
                <button
                  type="button"
                  className="btn small"
                  onClick={() => setShowAsrKey((v) => !v)}
                >
                  {showAsrKey ? '隐藏' : '显示'}
                </button>
              </div>
            </label>
          </div>
        )}

        <div className="grid">
          <label className="field">
            <span>ASR 模型</span>
            <input
              type="text"
              placeholder={settings.asr.protocol === 'dashscope-chat' ? 'qwen3-asr-flash' : 'whisper-1'}
              value={settings.asr.model}
              onChange={(event) => patchAsr({ model: event.target.value })}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
          <label className="field">
            <span>音频语言提示（可选）</span>
            <input
              type="text"
              placeholder="留空自动检测；如 en、ja、zh"
              value={settings.asr.language}
              onChange={(event) => patchAsr({ language: event.target.value })}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
        </div>

        <div className="banner info">
          实时识别只在弹窗中手动开启；会捕获当前标签页音频，每约 10 秒切段发送到你的 ASR
          接口，再翻译并叠加显示。有数秒到十几秒延迟，并产生额外 API 用量；静音片段会自动跳过。
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>3. 上下文翻译</h2>
          <p className="hint">让整段视频的术语、人名、语气保持一致，而不是逐句孤立翻译。</p>
        </div>

        <div className="checkbox-grid">
          <label className="check">
            <input
              type="checkbox"
              checked={settings.context.enabled}
              onChange={(event) => patchContext({ enabled: event.target.checked })}
            />
            <span>启用上下文（前文译文、后文预告、视频信息、术语表）</span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={settings.context.useVideoMeta}
              onChange={(event) => patchContext({ useVideoMeta: event.target.checked })}
              disabled={!settings.context.enabled}
            />
            <span>使用视频标题 / 频道 / 简介作为背景</span>
          </label>
        </div>

        <label className="field">
          <span>术语表（每行一条：原文=译名）</span>
          <textarea
            placeholder={'OpenAI=OpenAI\nagent=智能体\nprompt=提示词'}
            value={settings.context.glossaryText}
            onChange={(event) => patchContext({ glossaryText: event.target.value })}
            disabled={!settings.context.enabled}
            spellCheck={false}
          />
          <span className="hint">
            翻译时优先按此表统一译名。每次请求会带上最近 4 句前文（含已译结果）与接下来 3
            句原文作为上下文。
          </span>
        </label>

        <div className="grid">
          <label className="field">
            <span>提前预翻译批次数</span>
            <select
              value={settings.context.prefetchAheadBatches}
              onChange={(event) =>
                patchContext({ prefetchAheadBatches: Number(event.target.value) })
              }
              disabled={!settings.context.enabled}
            >
              {[0, 1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? '不预取（只译当前）' : `当前批次之后 ${n} 批`}
                </option>
              ))}
            </select>
            <span className="hint">只看当前片段时调小可节省用量；连续观看建议 2–3。</span>
          </label>

          <label className="field">
            <span>每批最大句数</span>
            <input
              type="number"
              min={1}
              max={30}
              value={settings.batch.maxSentences}
              onChange={(event) =>
                patchBatch({ maxSentences: Number(event.target.value) || 1 })
              }
            />
          </label>
          <label className="field">
            <span>每批最大字符数</span>
            <input
              type="number"
              min={200}
              max={4000}
              step={100}
              value={settings.batch.maxChars}
              onChange={(event) =>
                patchBatch({ maxChars: Number(event.target.value) || 1200 })
              }
            />
            <span className="hint">批次越大越省请求，但延迟更高，也更容易超出模型上下文。</span>
          </label>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>4. 字幕显示</h2>
          <p className="hint">弹窗中也可以快速切换目标语言、显示方式、字号与位置。</p>
        </div>

        <div className="grid">
          <label className="field">
            <span>显示方式</span>
            <select
              value={settings.display.mode}
              onChange={(event) =>
                patchDisplay({
                  mode: event.target.value === 'translated' ? 'translated' : 'bilingual',
                })
              }
            >
              <option value="bilingual">双语（原文 + 译文）</option>
              <option value="translated">仅译文</option>
            </select>
          </label>
          <label className="check" style={{ alignSelf: 'end', paddingBottom: 6 }}>
            <input
              type="checkbox"
              checked={settings.display.hideNativeCaptions}
              onChange={(event) => patchDisplay({ hideNativeCaptions: event.target.checked })}
            />
            <span>显示译文时隐藏 YouTube 原生字幕（避免重叠）</span>
          </label>
        </div>

        <label className="check">
          <input
            type="checkbox"
            checked={settings.display.showTranscript}
            onChange={(event) => patchDisplay({ showTranscript: event.target.checked })}
          />
          <span>
            默认显示完整字幕文稿面板（文章视图：可回看全文与上文、点击句子跳转、可翻译全文）
          </span>
        </label>

        <div className="slider-grid">
          <label className="slider">
            <span className="slider-head">
              <span>字号</span>
              <span className="value">{preview.fontSize}px</span>
            </span>
            <input
              type="range"
              min={14}
              max={64}
              step={1}
              value={preview.fontSize}
              onChange={(event) => patchDisplay({ fontSize: Number(event.target.value) })}
            />
          </label>
          <label className="slider">
            <span className="slider-head">
              <span>距视频底部</span>
              <span className="value">{preview.bottomPercent}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={60}
              step={1}
              value={preview.bottomPercent}
              onChange={(event) => patchDisplay({ bottomPercent: Number(event.target.value) })}
            />
          </label>
          <label className="slider">
            <span className="slider-head">
              <span>文字不透明度</span>
              <span className="value">{Math.round(preview.textOpacity * 100)}%</span>
            </span>
            <input
              type="range"
              min={0.3}
              max={1}
              step={0.05}
              value={preview.textOpacity}
              onChange={(event) =>
                patchDisplay({ textOpacity: Number(event.target.value) })
              }
            />
          </label>
          <label className="slider">
            <span className="slider-head">
              <span>背景不透明度</span>
              <span className="value">{Math.round(preview.backgroundOpacity * 100)}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={0.95}
              step={0.05}
              value={preview.backgroundOpacity}
              onChange={(event) =>
                patchDisplay({ backgroundOpacity: Number(event.target.value) })
              }
            />
          </label>
        </div>

        <div className="preview" aria-label="字幕样式预览">
          <span className="preview-tag">预览</span>
          <div
            className="preview-caption"
            style={{
              bottom: `${previewBottom}%`,
              fontSize: `${Math.round(preview.fontSize * 0.55)}px`,
              color: `rgba(255,255,255,${preview.textOpacity})`,
              background: `rgba(0,0,0,${preview.backgroundOpacity})`,
            }}
          >
            {preview.mode === 'bilingual' && (
              <div className="src">This is how the original caption looks.</div>
            )}
            <div>译文会以这样的样式叠加在视频上</div>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <h2>5. 使用说明与隐私</h2>
        </div>
        <ul className="note-list">
          <li>使用前需要点击下方“保存设置”，并在浏览器弹窗中允许访问你填写的 API 域名。</li>
          <li>翻译结果缓存在本机浏览器中（最多 400 批），可在下方清除；不会上传到其它服务器。</li>
          <li>
            有字幕的视频：优先使用人工字幕，其次 YouTube 自动字幕，再对整句分批翻译；成对的
            API 请求会带上视频信息、术语表和上下文。
          </li>
          <li>
            无字幕的视频：在视频页点击扩展图标，使用“开启实时 AI 字幕”捕获标签页音频并分段识别。
            直播与 Shorts 暂不支持。
          </li>
          <li>
            API Key 存在 <span className="code">chrome.storage.local</span>
            ，不是系统级保险箱；请勿在共享电脑上保存敏感 Key。
          </li>
        </ul>
        <div className="danger-zone">
          <button
            type="button"
            className="btn danger"
            disabled={cacheBusy}
            onClick={() => void handleClearAllCache()}
          >
            {cacheBusy ? '正在清除…' : '清除全部翻译缓存'}
          </button>
          {cacheStatus && <span className="hint">{cacheStatus}</span>}
        </div>
      </section>

      <div className="save-bar">
        <div className="save-bar-inner">
          <div
            className={`status ${
              saveStatus
                ? saveStatus.kind === 'info'
                  ? 'muted'
                  : saveStatus.kind
                : dirty
                  ? 'warn'
                  : 'muted'
            }`}
            role="status"
          >
            {saveStatus
              ? saveStatus.text
              : dirty
                ? '有未保存的修改'
                : '所有修改已保存'}
          </div>
          <button
            type="button"
            className="btn primary"
            disabled={saveBusy || !dirty}
            onClick={() => void handleSave()}
          >
            {saveBusy ? '正在保存…' : '保存设置'}
          </button>
        </div>
      </div>
    </div>
  );
}
