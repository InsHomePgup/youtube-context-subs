# YouTube 上下文翻译字幕（ContextSubs）

给 YouTube 视频叠加 **上下文感知的 AI 翻译字幕** 的 Chrome Manifest V3 扩展：

- **有字幕**：读取人工字幕或 YouTube 自动字幕，整句分批翻译，叠加双语/仅译文。
- **没字幕**：可选实时 AI 语音识别兜底（`tabCapture` + Offscreen 文档 + Whisper 兼容 `/audio/transcriptions` 或 DashScope Qwen-ASR），识别后再翻译。
- **自带 Key、自定义地址**：任意 OpenAI 兼容 API（Base URL / API Key / 模型），请求直接从扩展发往你的接口。
- **上下文翻译**：每次请求携带视频标题/频道/简介、术语表、最近 4 句上文（含译文）和接下来 3 句原文。
- **工程化**：Vite 8（Rolldown）+ React 19 + TypeScript 7 + CRXJS 3 + Vitest 5，核心逻辑与浏览器依赖解耦，110 个单元测试。

## 为什么做、和已有项目的关系

开发前调研了同类开源项目，并借鉴了其中 MIT 许可项目最被验证的思路：

| 项目 | 许可 | 借鉴点 |
| --- | --- | --- |
| [yt-subtitle-translate](https://github.com/guoshihong06/yt-subtitle-translate) | MIT | MAIN world 拦截 `/api/timedtext`、字幕清洗/分句、OpenAI 兼容客户端、提示词 JSON 协议 |
| [BringYourSub](https://github.com/Vartmor/BringYourSub) | MIT | Whisper 兜底无字幕视频、整段上下文锁定（Context-Lock）翻译思路 |
| [bilingualtube](https://github.com/rxliuli/bilingualtube) | GPL-3.0 | 仅作产品对比（未复制代码） |
| [dual-read](https://github.com/skys-mission/dual-read) | — | 仅作产品对比（未复制代码） |
| [yt-dual-subs](https://github.com/Gythiro/yt-dual-subs) | MIT | 仅作产品/交互对比（未复制代码） |

与它们相比，本仓库的侧重：

1. 把「有字幕」和「没字幕」统一到同一套翻译/叠加管线里；
2. 上下文不只带标题，而是带**前文译文 + 后文预告 + 术语表**；
3. 只做 YouTube 字幕翻译，保持代码库小而清晰，便于长期维护；
4. 最新工具链（Vite 8 / TypeScript 7），核心算法全部有单元测试。

更细的借用声明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 功能

### 字幕翻译（有字幕视频）

- 轨道选择：优先默认音轨对应的**人工字幕**，其次是同语言自动字幕，再退到任意人工/自动轨道；不使用 YouTube 自带的 `tlang` 机翻轨道。
- 字幕获取顺序：
  1. 加载前已拦截到的 `/api/timedtext` 响应；
  2. 内容脚本直接请求 `captionTracks[].baseUrl`（`fmt=json3`）；
  3. 触发播放器开启对应字幕，等待 MAIN world 拦截到新响应；
  4. 仍失败时退化为观察页面原生字幕 DOM 做实时翻译。
- 字幕清洗：合并滚动累积的 ASR 字幕、按标点/停顿/长度切句、CJK 文本不加多余空格。
- 叠加层：Shadow DOM 隔离样式，支持双语/仅译文、字号、底部位置、文字/背景不透明度、隐藏原生字幕；广告期间自动隐藏。
- **完整文稿面板（文章视图）**：播放器右侧显示整段字幕文稿（原文 + 译文），保留过去上下文；当前句高亮并自动跟随，手动滚动后暂停跟随并出现「回到当前」；点击任意句子跳转视频；文字可选中复制；顶部显示「已译 x/y」与「翻译全文」按钮（把剩余句子全部排队翻译）。弹窗「文章视图 → 显示完整字幕文稿」或设置页可开关，关闭面板会记住偏好。
- 按播放头优先翻译当前批次，并预取前方若干批次；支持「后台预翻译全片」/文稿面板「翻译全文」。
- 翻译结果缓存在本机（最多 400 批，按视频/轨道/语言/模型/内容隔离）。

### 实时语音识别（无字幕视频）

在扩展弹窗中点击 **开启实时 AI 字幕**：

- 通过 `chrome.tabCapture` 捕获当前标签页音频（需点击扩展图标，Chrome 要求用户手势）；
- Offscreen 文档用 `MediaRecorder` 每约 10 秒生成一个独立音频分片，并把捕获的音频接回扬声器（避免视频被静音）；
- 用 256 点 FFT 能量峰值跳过静音分片，避免 Whisper 对静音产生幻觉；
- 分片按所选协议转写（默认复用翻译 API 的 Base URL/Key，可单独配置）：
  - 默认 OpenAI 兼容 `/audio/transcriptions`（multipart，Whisper 系模型）；上一段转写文本作为下一段的 `prompt`；
  - DashScope Qwen-ASR（`/chat/completions` + `input_audio` Data URI，如 `qwen3-asr-flash`）；阿里云百炼不提供 `/audio/transcriptions`，复用百炼时选此项；
- 识别文本立即用最近几段作为上下文翻译，并显示在叠加层（约 6–14 秒展示窗口，暂停时保持）；
- 任意时刻可在弹窗停止；切换视频、关闭标签页或页面跳转会自动停止。

### 上下文翻译细节

- 批次：按 `maxSentences`（默认 10）与 `maxChars`（默认 1200）切批。
- 请求提示词包含：
  - 视频标题、频道、简介（截断 320 字符）
  - 术语表（`原文=译名`，最多 100 条）
  - `previous`：最近 4 句上文（已译时带译文）
  - `next`：接下来 3 句原文（仅作理解，不翻译）
  - `items`：当前批次 `[{id, text}]`
- 模型必须返回同 id 的 JSON 数组；解析器兼容代码块、前后说明文字、`{items:[...]}` 包装、id→文本映射；缺失 id 会自动补译一次。
- 失败处理：429/5xx/网络/超时/格式错误指数退避重试；上下文超长自动把批次对半拆分；401/额度/配置错误停止并提示重试。
- 当源字幕语言与目标语言一致时仍可正常显示（不做特殊跳过）。

## 安装（从源码加载）

要求：Node.js ≥ 22.12、pnpm 11、桌面版 Chrome ≥ 119。

```bash
pnpm install
pnpm test
pnpm build
```

在 Chrome 打开 `chrome://extensions` → 开启「开发者模式」→「加载已解压的扩展程序」→ 选择本项目的 `dist/`。

可选：在 `chrome://extensions/shortcuts` 中修改/确认打开弹窗的快捷键（默认 `Alt+Shift+Y`）。

## 配置

点击扩展图标 →「设置」，或点扩展详情里的「扩展程序选项」。

设置页支持「导入配置 JSON / 导出配置 JSON」：导入文件可以是完整设置，也可以只含部分字段（例如只有 `api.baseUrl`、`api.apiKey`、`api.model`），未提供的字段保持当前值；导入后需点击「保存设置」并授权对应 API 域名。导出文件包含 API Key，请勿提交到公开仓库。

### 1. 翻译 API

| 字段 | 说明 |
| --- | --- |
| API Base URL | 任意 OpenAI 兼容地址，可填根路径（`https://api.deepseek.com/v1`）、带版本路径（`https://openrouter.ai/api/v1`）或完整 `/chat/completions` 地址；只填域名会自动补 `https://` 与 `/v1/chat/completions` |
| API Key | 仅保存在本机 `chrome.storage.local`；留空时不发送 `Authorization` 头（适配本地 Ollama/LM Studio） |
| 模型 | 任意聊天模型名，如 `gpt-4o-mini`、`deepseek-chat` |
| 测试连接 | 用当前表单值发一次最小请求并展示结果 |

预设：OpenAI、DeepSeek、OpenRouter、SiliconFlow、Ollama 本地（`http://localhost:11434/v1`）。

保存/测试时 Chrome 会弹出主机权限确认，用于授权扩展访问你填写的 API 域名（`optional_host_permissions`），不授权则请求会被浏览器拦截。

### 2. 语音识别（ASR）

- 接口协议：
  - **OpenAI 兼容 `/audio/transcriptions`**（默认）：multipart 上传 `file`、`model`，可选 `language`、`prompt`，适用于 `whisper-1`、`whisper-large-v3` 等 Whisper 兼容接口；
  - **DashScope Qwen-ASR**：走 OpenAI 兼容 `/chat/completions`，`messages[].content` 使用 `input_audio` Data URI（如模型 `qwen3-asr-flash`）。阿里云百炼/DashScope **没有** `/audio/transcriptions` 端点，复用百炼时请选择此项；切换协议时界面会自动把默认模型从 `whisper-1` 改为 `qwen3-asr-flash`。
- 默认复用翻译 API 的 Base URL 与 Key，模型默认 `whisper-1`；可关闭复用单独填写。
- 两种协议都支持 Chrome `MediaRecorder` 的 `webm/opus` 分片；若服务商只接受 wav/mp3，需要在网关侧转码。
- 如果误用 `/audio/transcriptions` 访问 DashScope 得到 404，错误提示会直接告知切换协议与模型名。

### 3. 上下文 / 显示

- 开关上下文、视频信息、术语表、预取批次数、批大小。
- 字幕显示方式、字号、距底部百分比、文字/背景不透明度、是否隐藏原生字幕。
- 默认是否显示「完整字幕文稿」文章视图面板。
- 术语表每行一条：`OpenAI=OpenAI`、`agent=智能体`。

## 架构

```mermaid
flowchart LR
  subgraph Page["YouTube 页面"]
    MAIN["MAIN world 注入<br/>拦截 timedtext / 读取播放器"]
    CON["content script<br/>控制器 / 叠加层 / DOM 兜底"]
    VID["video + 原生字幕 DOM"]
  end
  subgraph Ext["扩展环境"]
    POP["Popup / Options"]
    BG["Background Service Worker<br/>API 客户端 / 缓存 / 消息路由"]
    OFF["Offscreen Document<br/>tabCapture 录音 / 转写"]
  end
  API["你的 OpenAI 兼容 API"]
  ASR["你的 ASR 接口<br/>/audio/transcriptions 或 Qwen-ASR /chat/completions"]

  MAIN <-->|postMessage 桥| CON
  VID <--> CON
  POP <-->|runtime 消息| CON
  POP <-->|runtime 消息| BG
  CON -->|TRANSLATE_BATCH| BG
  BG -->|chat/completions| API
  BG -->|ASR 状态 / 分片转发| CON
  OFF -->|ASR_CHUNK / ERROR| BG
  OFF -->|ASR 请求| ASR
  CON -.->|getMediaStreamId 在弹窗点击时| OFF
```

核心模块边界（详细说明见 [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)）；后续优化计划见 [docs/TODO.md](./docs/TODO.md)。

```text
src/
  core/                 纯逻辑，可在 Node 中单测，不依赖 chrome.*
    captions/           parse / clean / tracks / batch
    translate/          url / prompt / client / scheduler
    storage/            settings / cache
  shared/               类型、常量、语言表、消息名
  inject/               MAIN world 播放器桥（无 import 的 IIFE）
  content/              控制器、桥接、叠加层、DOM 字幕兜底
  background/           消息路由、API 调用、缓存、ASR 会话、Offscreen 管理
  offscreen/            tabCapture 音频采集、分片、转写
  popup/ options/       React UI
  ui/                   共享样式 token
tests/                  110 个 Vitest 单元测试
```

## 开发

```bash
pnpm dev          # Vite/CRXJS 开发模式
pnpm typecheck    # tsc --noEmit（TypeScript 7）
pnpm test         # vitest run
pnpm build        # typecheck + vite build → dist/
pnpm icons        # 重新生成扩展图标（无外部依赖）
```

开发模式加载 `dist/` 后，改内容脚本/页面需刷新扩展；`src/inject/index.iife.ts` 必须保持无 import 且以 `.iife.ts` 命名，保证 `document_start` 同步执行。

## 隐私与权限

- 不上传视频、Cookie、YouTube 账号信息；无遥测、无自建服务器。
- API Key、设置、翻译缓存只存在本机 `chrome.storage.local`；ASR 会话元数据存在 `chrome.storage.session`。
- 文本只发送到你配置的 API 地址：翻译发到 `/chat/completions`，ASR 发到 `/audio/transcriptions`（OpenAI 协议）或 `/chat/completions`（DashScope Qwen-ASR）。
- 权限说明：

| 权限 | 用途 |
| --- | --- |
| `storage` | 保存设置、缓存、ASR 会话 |
| `offscreen` | 创建后台文档处理标签页音频 |
| `tabCapture` + `activeTab` | 用户点击扩展图标后捕获当前标签页音频 |
| `https://*.youtube.com/*` | 注入内容脚本、读取字幕、叠加字幕 |
| `optional_host_permissions` | 保存/测试时按需申请你填写的 API 域名 |

## 已知限制

- 仅支持普通 `/watch` 视频；**直播与 Shorts 暂不支持**。
- YouTube 的 `/api/timedtext` 需要播放器签发的 `pot`，直接请求常返回空；本扩展通过拦截 + 触发播放器轨道加载绕过。若 YouTube 改版导致失败，会退化为页面字幕实时翻译或提示开启实时 ASR。
- 实时 ASR 有明显延迟（约 10 秒分片 + 转写/翻译时间），且按「收到后展示约 6–14 秒」近似同步；它不是逐词实时字幕。无字幕视频使用实时 ASR/页面字幕兜底时，已识别的段落会按顺序追加到文稿面板；若视频自带字幕轨道，面板显示原字幕文稿。
- 实时 ASR 依赖服务商支持所选协议、`webm/opus` 上传与模型名一致；DeepSeek 等纯文本模型不能用于 ASR，阿里云百炼需选择 DashScope Qwen-ASR + `qwen3-asr-flash`。静音判断使用音频能量阈值，极低音量语音可能被跳过。
- 翻译效果取决于你选择的模型与提示词；专业术语建议维护术语表。
- 自动化冒烟使用 mock YouTube 页面 + mock OpenAI 接口验证了「拦截字幕 → 清洗分句 → 翻译 → 叠加显示 → 原生隐藏」全链路；真实 Chrome 的 `tabCapture` 需要点击扩展图标获得用户手势，无法在无头自动化中验证，需手动在真实视频页确认。

## 贡献与许可

- 欢迎 issue / PR；提交前请运行 `pnpm typecheck && pnpm test && pnpm build`。
- 本项目采用 [MIT License](./LICENSE)。第三方致谢与许可文本见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)，隐私说明见 [PRIVACY.md](./PRIVACY.md)。
