import { containsCjk } from './containsCjk';
import type { Task } from './contract/backgroundTask';

export const BACKGROUND_COMMAND_TITLE: Readonly<Record<'zh' | 'en', string>> = {
  zh: '后台命令',
  en: 'Background command',
};

export const LOCAL_PREVIEW_TASK_TITLE = { zh: '本地预览服务', en: 'Local preview server' } as const;

export function shellUrlTargetTitle(command: string): string | undefined {
  const url = command.match(/\bhttps?:\/\/[^\s'"<>;|&\\]+/i);
  if (!url) return undefined;
  try {
    return new URL(url[0]).host.slice(0, 40);
  } catch {
    return undefined;
  }
}

export function isReadableShellTaskTitle(title: string, command?: string): boolean {
  const trimmed = title.trim();
  return Boolean(trimmed)
    && (!/^[a-z\d_.+-]+$/.test(trimmed) || (command !== undefined && trimmed === shellUrlTargetTitle(command)))
    && !/[\r\n`]|(?:^|[\s"'(])(?:\.{0,2}\/|~\/|[A-Za-z]:\\)|\bsandbox-exec\b/i.test(trimmed)
    && !/^(?:npm|pnpm|yarn|bun|osascript|bash|sh|zsh)(?:\s|$)|^(?:python[\d.]*|node)(?:$|\s+(?:-|\S+\.(?:py|[cm]?js|sh)\b))|&&|\|\|/i.test(trimmed);
}

const FILE_ACTION_TITLE = {
  zh: { cp: '复制', mv: '移动', to: '到' },
  en: { cp: 'Copy', mv: 'Move', to: 'to' },
};

export function formatBackgroundFileActionTitle(
  action: 'cp' | 'mv', source: string, destination: string, language: 'zh' | 'en', maxLength: number,
): string {
  const words = FILE_ACTION_TITLE[language];
  const prefix = `${words[action]} `;
  const connector = ` ${words.to} `;
  const basenameBudget = maxLength - prefix.length - connector.length;
  const sourceBudget = Math.max(Math.floor(basenameBudget / 2), basenameBudget - destination.length);
  const shortSource = source.slice(0, sourceBudget);
  const shortDestination = destination.slice(0, basenameBudget - shortSource.length);
  return `${prefix}${shortSource}${connector}${shortDestination}`;
}

export function isEnglishBackgroundFileActionTitle(title: string): boolean {
  return /^(?:Copy|Move) [^\r\n]+ to [^\r\n]+$/.test(title);
}

export function isForeignBackgroundTaskTitle(title: string, language: 'zh' | 'en'): boolean {
  const hasCjk = containsCjk(title);
  // English file-action titles may include CJK basenames.
  return language === 'en'
    ? hasCjk && !isEnglishBackgroundFileActionTitle(title)
    : !hasCjk && /[A-Za-z]{2,}\s+[A-Za-z]/.test(title);
}

/** Choose a display title without changing the original task or notification payload. */
export function resolveBackgroundTaskTitle(
  task: { source?: Task['source']; title: string; command?: string },
  language: 'zh' | 'en',
  fallback: string,
): string {
  const shell = task.source === 'shell' || task.source === 'pty';
  if (!shell && task.source !== 'delegate_task' && task.source !== 'session_command_center') return task.title;
  if (shell) {
    if (task.title === LOCAL_PREVIEW_TASK_TITLE.zh || task.title === LOCAL_PREVIEW_TASK_TITLE.en) {
      return LOCAL_PREVIEW_TASK_TITLE[language];
    }
    if (task.title.trim() === task.command?.trim() || !isReadableShellTaskTitle(task.title, task.command)) return fallback;
  }
  return isForeignBackgroundTaskTitle(task.title, language) ? fallback : task.title;
}
