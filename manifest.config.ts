import { defineManifest } from '@crxjs/vite-plugin';
import pkg from './package.json';
import { YOUTUBE_URL_PATTERNS } from './src/shared/constants';

// Explicit <string> keeps CRXJS file-path fields as plain strings under TypeScript 7.
export default defineManifest<string>({
  manifest_version: 3,
  name: 'YouTube 上下文翻译字幕',
  short_name: 'ContextSubs',
  description:
    '给 YouTube 视频叠加 AI 上下文翻译字幕：自定义 OpenAI 兼容 API，支持双语显示；无字幕视频可用实时语音识别兜底。',
  version: pkg.version,
  minimum_chrome_version: '119',
  icons: {
    16: 'icons/icon16.png',
    32: 'icons/icon32.png',
    48: 'icons/icon48.png',
    128: 'icons/icon128.png',
  },
  action: {
    default_popup: 'src/popup/index.html',
    default_title: 'YouTube 上下文翻译字幕',
    default_icon: {
      16: 'icons/icon16.png',
      32: 'icons/icon32.png',
      48: 'icons/icon48.png',
    },
  },
  commands: {
    _execute_action: {
      suggested_key: { default: 'Alt+Shift+Y' },
    },
  },
  options_ui: {
    page: 'src/options/index.html',
    open_in_tab: true,
  },
  background: {
    service_worker: 'src/background/index.ts',
    type: 'module',
  },
  permissions: ['storage', 'offscreen', 'tabCapture', 'activeTab'],
  host_permissions: [...YOUTUBE_URL_PATTERNS],
  optional_host_permissions: ['https://*/*', 'http://*/*'],
  content_scripts: [
    {
      matches: YOUTUBE_URL_PATTERNS,
      js: ['src/content/index.ts'],
      run_at: 'document_idle',
    },
    {
      // Self-contained, no imports: must run in the page's MAIN world.
      matches: YOUTUBE_URL_PATTERNS,
      js: ['src/inject/index.iife.ts'],
      run_at: 'document_start',
      world: 'MAIN',
    },
  ],
});
