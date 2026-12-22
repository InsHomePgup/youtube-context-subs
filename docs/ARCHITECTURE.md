# 架构说明

## 设计原则

1. **`src/core/` 是纯逻辑**：不引用 `chrome.*`、DOM 或扩展 API，全部可在 Node/Vitest 中直接测试。
   - `captions/`：字幕解析、清洗、切句、轨道选择、分批与上下文构造。
   - `translate/`：URL 归一化、提示词构造/解析、OpenAI 兼容客户端、翻译调度器。
   - `storage/`：设置合并/校验、翻译缓存（存储适配器可注入）。
2. **浏览器边界各自收口**：`content/controller.ts` 负责编排状态机，`overlay.ts` 是当前句叠加层，`transcriptPanel.ts` 是文章视图文稿面板（全文/高亮跟随/点击跳转/翻译全文），`bridge.ts` 是 MAIN world 命令桥，`domCaptions.ts` 是原生字幕 DOM 兜底，`protocol.ts` 负责边界消息校验；`background` 负责网络请求、权限检查、缓存与 ASR 会话；`offscreen` 只负责音频采集与转写；`inject` 是 MAIN world 的薄桥；`shared/guards.ts` 收口通用运行时类型守卫。
3. **消息显式路由**：所有 `chrome.runtime` 消息带 `target` 字段（`background` / `offscreen` / `content` / `popup`），避免多个上下文相互误收。
4. **缓存键包含完整语义输入**：提示词版本、模型、接口地址、目标语言、视频信息、术语表、上下文源文本、当前 items 共同参与哈希。

## 运行流程（有字幕）

```text
页面加载
  ├─ inject (MAIN, document_start)：包一层 fetch/XHR，记录 /api/timedtext 响应
  └─ content (ISOLATED, document_idle)：每 500ms 检查 URL 视频 id（SPA 安全）
        │  bridge.command(GET_STATE)
        ▼
  读取播放器：videoId、标题/频道/简介、字幕轨道、默认字幕语言
        │  selectPreferredTrack
        ▼
  获取字幕（按顺序尝试）
    1) 已拦截的 capture（按 lang/kind/v 匹配，忽略 tlang）
    2) 直接 fetch(baseUrl + fmt=json3)
    3) 触发播放器轨道加载并等待新 capture（4s）
    4) 页面原生字幕 DOM 观察兜底
        │  parseCaptionPayload → buildCaptionData（去重滚动/分句）
        ▼
  TranslationScheduler（当前批次优先，按播放头预取）
        │  rpcTranslate → TRANSLATE_BATCH
        ▼
  background：校验配置与主机权限 → cache.get → translateBatch → cache.set
        │  chat/completions（OpenAI 兼容，上下文提示词）
        ▼
  翻译结果写回 scheduler.translated
        │
        ▼
  100ms 渲染循环：findActiveSentenceIndex(video.currentTime) → overlay.setCaption
        │
        └─ transcriptPanel：全量 sentences 原文 + scheduler.translated 增量同步，
           高亮当前句并在“跟随中”模式下居中滚动；点击句子回写 video.currentTime
```

### 状态机（ContentState.phase）

```mermaid
stateDiagram-v2
  [*] --> loading: 识别到 /watch
  loading --> disabled: 总开关关闭
  loading --> unsupported: Shorts / 直播 / 非视频页
  loading --> no_captions: 无字幕轨道
  loading --> ready: 字幕获取成功
  loading --> live_dom: 轨道存在但读取失败，观察 DOM
  loading --> error: 播放器不可读
  live_dom --> ready: 不适用（DOM 模式直接实时翻译）
  live_dom --> error: 6 秒内无字幕行
  ready --> error: 最终翻译失败（可重试）
  error --> ready: 重试成功 / 新批次成功（非致命错误）
  no_captions --> asr: 弹窗开启实时 ASR
  ready --> asr: 弹窗开启实时 ASR
  asr --> ready: ASR 停止且已有字幕
  asr --> no_captions: ASR 停止且无字幕
  any --> loading: 切换视频 / 保存相关设置
```

- 「ready/error」状态仍会渲染当前句原文（译文未到时只显示原文）。
- 非致命翻译错误（`rate_limit` / `network` / `timeout` / `server` / `invalid_response`）重试耗尽后调度器继续处理其他批次；`auth` / `quota` / `missing_config` / `permission` / `not_found` / `invalid_request` 会停止调度并等待用户修复配置后重试。
- `context_length` 或首次 `invalid_response` 会把多句批次对半拆分重试。

## 内容脚本消息

### 页面桥（`window.postMessage`，source = `ytcs`）

| 方向 | type | 作用 |
| --- | --- | --- |
| inject → content | `INJECT_READY` | 注入脚本就绪 |
| inject → content | `TIMEDTEXT_CAPTURE` | 捕获到一条 timedtext 响应（最多保留 6 条） |
| content → inject | `COMMAND` | `GET_STATE` / `GET_CAPTURES` / `ENABLE_CAPTIONS` / `HIDE_CAPTIONS` |
| inject → content | `COMMAND_RESULT` | 命令结果（带 `requestId`） |

### 扩展消息

| type | 发送方 → 接收方 | 说明 |
| --- | --- | --- |
| `TRANSLATE_BATCH` | content → background | 翻译一批句子（含上下文），返回 `{ok, items, cached}` 或 `{ok:false, errorCode, error}` |
| `TEST_API` | options → background | 测试连接（使用表单值，不落盘） |
| `CLEAR_CACHE` | popup/options → background | 清除全部或某视频前缀的缓存 |
| `GET_STATE` / `RETRY` / `PREFETCH_ALL` / `RELOAD` | popup → content | 查询状态、重试失败批次、预翻译全片、清缓存后重建调度 |
| `ASR_START` | popup → background | 传入 `tabId` + `streamId`（popup 内用 `tabCapture.getMediaStreamId` 获取） |
| `ASR_STOP` / `ASR_STATUS` | popup/content → background | 停止、查询会话 |
| `ASR_OFFSCREEN_START` / `ASR_OFFSCREEN_STOP` | background → offscreen | 启动/停止录音（携带 `config`、`protocol`、`language`、`chunkMs`） |
| `ASR_CHUNK` / `ASR_ERROR` | offscreen → background | 分片转写结果 / 错误 |
| `ASR_CHUNK` / `ASR_ERROR` / `ASR_STATE` | background → content | 转发给页面做实时翻译与展示 |
| `ASR_OFFSCREEN_STOPPED` | offscreen → background | 致命错误或停止后的清理 |

## 存储

| key | 位置 | 内容 |
| --- | --- | --- |
| `ytcs:settings` | `chrome.storage.local` | `ExtensionSettings`（加载时用 `mergeSettings` 兜底/裁剪） |
| `ytcs:cache` | `chrome.storage.local` | `{ [key]: { at, scope, items } }`，最多 400 条，写入失败时丢弃最旧一半重试 |
| `ytcs:asrSession` | `chrome.storage.session` | 当前 ASR 会话 `{tabId, sessionId, startedAt, chunks, lastError}`，Service Worker 重启后可恢复 |

ASR 会话同一时间只允许一个；新会话启动、标签页关闭/刷新、页面 `pagehide`、切视频都会清理。

## 关键设计取舍

- **内容脚本不做跨域请求**：MV3 内容脚本受页面 CORS 限制，翻译/测试/ASR 请求统一走 background 或 offscreen，配合 `optional_host_permissions`。
- **文稿面板复用调度器**：`display.showTranscript` 控制面板显隐（持久化在设置里，关闭面板按钮会写回 `false`）；面板只渲染已拿到的 sentences 原文，译文通过 `syncTranslations(scheduler.getTranslatedMap())` 增量补全；「翻译全文」调用调度器的 `prefetchAllBatches()`，不额外发请求。实时模式（DOM 兜底 / 无字幕 ASR）下按分片追加句子与译文。
- **缓存键含 endpoint 与模型**：避免换网关/换模型后误用旧译文；`previous` 只取源文本参与哈希，前文译文暂时缺失时仍可命中缓存。
- **调度器不 Abort 进行中的请求**：切换播放位置时让在途请求完成并写缓存，新播放头立刻成为最高优先级。
- **ASR 双协议**：`transcribeAudio` 支持 `openai-transcriptions`（multipart `/audio/transcriptions`）与 `dashscope-chat`（`/chat/completions` + `input_audio` Data URI，模型 `qwen3-asr-flash`）；offscreen 会话携带 `settings.asr.protocol`。DashScope 的 system 消息虽可放背景词，但对非语音音频容易复读提示词，所以 Qwen-ASR 路径不发送上一段转写，只保留翻译阶段的上下文。
- **ASR 不用流式 WebSocket**：不同 OpenAI 兼容网关的实时协议差异大；10 秒分片 + HTTP 转写 + 上下文翻译兼容性最好，代价是延迟。
- **Offscreen 把音频接回 `AudioContext.destination`**：`tabCapture` 会接管标签页音频输出，不接回则视频无声；同时用 Analyser 峰值跳过静音分片。
- **原生字幕隐藏用 class 切换**：仅当叠加层有内容且开关打开时给播放器加 `ytcs-hide-native`；DOM 兜底模式仍可读取节点文本更新。

## 测试策略

- 纯逻辑单测：字幕解析（json3/srv1/srv3/vtt）、滚动去重、分句、轨道选择/URL 匹配、批处理/上下文、提示词与鲁棒解析、URL 规则、客户端错误分类/补译、调度器优先级/重试/拆分/重试失败、缓存 LRU/持久化、设置裁剪与权限 origin。
- 浏览器冒烟（本地手动脚本，不入库）：加载 `dist/`，用 Playwright 的路由拦截模拟 YouTube 播放器与 OpenAI 接口，验证 MAIN/ISOLATED 桥、轨道获取、缓存、翻译请求、叠加层与原生字幕隐藏。
