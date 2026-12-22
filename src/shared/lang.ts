export interface TargetLanguage {
  code: string;
  label: string;
  promptName: string;
}

export const TARGET_LANGUAGES: TargetLanguage[] = [
  { code: 'zh-CN', label: '简体中文', promptName: '简体中文' },
  { code: 'zh-TW', label: '繁體中文', promptName: '繁體中文' },
  { code: 'en', label: 'English', promptName: 'English' },
  { code: 'ja', label: '日本語', promptName: '日本語' },
  { code: 'ko', label: '한국어', promptName: '한국어' },
  { code: 'es', label: 'Español', promptName: 'Español' },
  { code: 'fr', label: 'Français', promptName: 'Français' },
  { code: 'de', label: 'Deutsch', promptName: 'Deutsch' },
  { code: 'ru', label: 'Русский', promptName: 'Русский' },
  { code: 'pt', label: 'Português', promptName: 'Português' },
  { code: 'it', label: 'Italiano', promptName: 'Italiano' },
  { code: 'ar', label: 'العربية', promptName: 'العربية' },
  { code: 'th', label: 'ไทย', promptName: 'ไทย' },
  { code: 'vi', label: 'Tiếng Việt', promptName: 'Tiếng Việt' },
  { code: 'id', label: 'Bahasa Indonesia', promptName: 'Bahasa Indonesia' },
  { code: 'tr', label: 'Türkçe', promptName: 'Türkçe' },
];

export function targetLanguageLabel(code: string): string {
  return TARGET_LANGUAGES.find((l) => l.code === code)?.label ?? code;
}

export function promptLanguageName(code: string): string {
  const hit = TARGET_LANGUAGES.find((l) => l.code === code);
  if (hit) return hit.promptName;
  return code;
}

/** Loose comparison used to detect "source is already the target language". */
export function normalizeLangCode(code: string | undefined | null): string {
  const c = (code ?? '').trim().toLowerCase().replace(/_/g, '-');
  if (!c) return '';
  if (c === 'zh' || c === 'zh-hans' || c === 'zh-cn' || c === 'zh-sg') return 'zh-cn';
  if (c === 'zh-hant' || c === 'zh-tw' || c === 'zh-hk') return 'zh-tw';
  return c.split('-')[0]!;
}

export function isSameLanguage(a: string | undefined, b: string | undefined): boolean {
  const na = normalizeLangCode(a);
  const nb = normalizeLangCode(b);
  return na !== '' && na === nb;
}
