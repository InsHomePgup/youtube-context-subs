# 隐私说明

本扩展（YouTube 上下文翻译字幕 / ContextSubs）不提供任何后端服务，也不收集遥测数据。

## 数据流

- **字幕翻译**：字幕文本、视频标题/频道/简介、你填写的术语表与上下文会发送到你配置的 OpenAI 兼容接口（`/chat/completions`）。请求由扩展的 Background Service Worker 直接发出。
- **实时语音识别（可选）**：仅在你于弹窗点击「开启实时 AI 字幕」后，扩展捕获当前标签页音频，切成约 10 秒的分片并发送到你配置的 `/audio/transcriptions` 接口。音频分片在浏览器内存中处理，不保存到磁盘。
- **不发送**：视频本身、Cookie、YouTube 账号信息、浏览历史、API Key 之外的任何凭据。

## 本地存储

| 数据 | 位置 | 说明 |
| --- | --- | --- |
| 设置与 API Key | `chrome.storage.local`（`ytcs:settings`） | 仅保存在本机浏览器；清除扩展数据会删除 |
| 翻译缓存 | `chrome.storage.local`（`ytcs:cache`） | 最多 400 批，只含原文/译文/作用域，可在设置页或弹窗清除 |
| ASR 会话状态 | `chrome.storage.session` | 仅浏览器会话期间存在，含标签页 id、分片计数、错误信息 |

API Key 存在浏览器本地存储中，并非系统级保险箱；请勿在共享设备上保存敏感 Key。

## 权限

- `storage`：保存设置、缓存、ASR 会话。
- `offscreen`：在后台文档中处理标签页音频（录音与播放回扬声器）。
- `tabCapture`、`activeTab`：仅在你点击扩展图标后捕获当前标签页音频。
- `https://*.youtube.com/*`：在 YouTube 页面运行内容脚本、读取字幕、叠加字幕。
- 可选主机权限（`https://*/*`、`http://*/*`）：仅用于你填写并保存的 API 域名；不授权则无法发出翻译/识别请求。

## 第三方接口

翻译与语音识别的数据处理方式由你选择的 API 服务商决定；请阅读其隐私政策与计费规则。
