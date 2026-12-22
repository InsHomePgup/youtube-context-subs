# 贡献指南

## 开发环境

- Node.js ≥ 22.12
- pnpm 11
- 桌面版 Chrome ≥ 119

```bash
pnpm install
pnpm dev          # 开发构建（CRXJS）
pnpm typecheck
pnpm test
pnpm build        # 产物在 dist/
```

加载 `dist/` 到 `chrome://extensions`（开发者模式 → 加载已解压的扩展程序）。

## 修改约定

1. **纯逻辑放 `src/core/`**：不要引入 `chrome.*` / DOM 依赖，方便单测与复用。存储通过参数注入（参考 `TranslationCache`）。
2. **需要浏览器能力的逻辑放边界模块**：
   - 网络请求、权限检查、缓存、ASR 会话：`src/background/`
   - 页面交互、播放器、叠加层：`src/content/`
   - 音频采集/转写：`src/offscreen/`
   - MAIN world 只做最小桥接：`src/inject/index.iife.ts`（保持无 import 且 `.iife.ts` 命名）
3. **消息必须带 `target`**，并在接收端校验类型；跨上下文的新消息请同步更新 `src/shared/messages.ts` 与 `docs/ARCHITECTURE.md`。
4. **改提示词或输出协议时提升 `PROMPT_VERSION`**（`src/shared/constants.ts`），使旧缓存失效。
5. **测试**：行为变化需要能在 `pnpm test` 中覆盖；避免真实计时器，使用可注入的 `sleep` / fake timers / 直接等待信号。
6. 提交前运行：

```bash
pnpm typecheck && pnpm test && pnpm build
```

## 添加新的兼容接口

当前客户端只依赖 OpenAI 兼容协议：

- 翻译：`POST {baseUrl}/v1/chat/completions`（或带版本路径 → `/chat/completions`）
- 语音识别：`POST {baseUrl}/v1/audio/transcriptions`

若需要额外的请求头/请求体兼容，请在 `src/core/translate/client.ts` 做最小抽象，不要在主流程里散落 provider 判断；并在 `tests/client.test.ts` 补对应测试。

## 报告问题

请附上：Chrome 版本、视频 URL（或是否为自动字幕/无字幕）、API 服务商与模型（不要贴 API Key）、扩展弹窗状态截图、Console/Service Worker 报错。
