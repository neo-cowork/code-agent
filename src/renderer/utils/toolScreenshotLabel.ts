// ============================================================================
// toolScreenshotLabel — Neo 自动保存的操作截图在卡片上的显示名
// host 落盘时用「工具名-毫秒时间戳.扩展名」（base64ImageArtifacts），工具名是内部名，
// 不该当文件名直接上屏。这里只换显示名；文件路径、打开 / 保存用的真实文件名都不动。
// ============================================================================

import type { Language } from '../i18n';

const TOOL_SCREENSHOT_FILE = /^(?:computer_use|browser_action)-(.+)\.(?:png|jpe?g|webp|gif)$/i;
const SESSION_SCREENSHOT_FILE = /^screenshot_(\d{13})\.png$/i;
const FILE_TIMESTAMP = /^\d{13}$/;

interface ToolScreenshotCopy {
  toolScreenshot: string;
  toolScreenshotAt: string;
}

/** 不是 Neo 自动保存的操作截图时返回 null，调用方照旧显示原文件名。 */
export function toolScreenshotDisplayName(
  fileRef: string | undefined,
  copy: ToolScreenshotCopy,
  language: Language,
): string | null {
  const fileName = fileRef?.split(/[?#]/, 1)[0]?.split(/[\\/]/).filter(Boolean).pop();
  const match = fileName ? TOOL_SCREENSHOT_FILE.exec(fileName) ?? SESSION_SCREENSHOT_FILE.exec(fileName) : null;
  if (!match) return null;
  // 时间取文件名里的落盘时间戳（与截图同一时刻）；读不出时间就只叫「截图」。
  if (!FILE_TIMESTAMP.test(match[1])) return copy.toolScreenshot;
  const capturedAt = new Date(Number(match[1]));
  const time = new Intl.DateTimeFormat(language === 'en' ? 'en-US' : 'zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(capturedAt);
  return copy.toolScreenshotAt.replace('{time}', time);
}
